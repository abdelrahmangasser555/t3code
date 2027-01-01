import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodePath from "node:path";

import { atomicWrite, atomicWriteJson, type DevspaceConfig, isRecord } from "./config.ts";
import { createHarness, HARNESS_TOOLS, HarnessError } from "./harness.ts";
import { createNativeMcp, type NativeSession } from "./nativeMcp.ts";
import { redactSecrets } from "./redact.ts";
import { processStartId, readStatus, releaseMetadata, statusIsLive } from "./release.ts";
import { DEVSPACE_CODE_APP_ID, devspaceAppName } from "@t3tools/shared/devspaceBrand";

const MAX_BODY = 1024 * 1024;
const PROTOCOLS = ["2025-03-26", "2025-06-18", "2025-11-25"];
const ACTIVE = ["preparing", "queued", "starting", "running", "waiting"];

function digest(value: string) {
  return NodeCrypto.createHash("sha256").update(value).digest();
}

function resolveMcpToken(config: DevspaceConfig): string {
  if (config.mcpToken) return config.mcpToken;
  const path = NodePath.join(config.baseDir, "devspace", "mcp-token");
  if (NodeFS.existsSync(path)) {
    const existing = NodeFS.readFileSync(path, "utf8").trim();
    if (existing) return existing;
  }
  const token = NodeCrypto.randomBytes(32).toString("base64url");
  atomicWrite(path, token + "\n");
  return token;
}

function reply(response: NodeHttp.ServerResponse, status: number, body?: unknown) {
  if (response.headersSent) {
    response.end();
    return;
  }
  if (body === undefined) {
    response.writeHead(status).end();
    return;
  }
  response.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
  });
  response.end(JSON.stringify(body));
}

async function readBody(request: NodeHttp.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > MAX_BODY) throw new HarnessError("Request body is too large.");
    chunks.push(buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function startDevspaceRuntime(options: {
  readonly config: DevspaceConfig;
  readonly origin: string;
  readonly serverPort: number;
  readonly issue: () => Promise<NativeSession>;
  readonly warn?: (message: string) => void;
}): Promise<() => Promise<void>> {
  const { config } = options;
  const release = releaseMetadata();
  NodeFS.mkdirSync(config.workspacesDir, { recursive: true });
  NodeFS.mkdirSync(config.skillsDir, { recursive: true });
  NodeFS.mkdirSync(config.brainDir, { recursive: true });
  NodeFS.mkdirSync(config.baseDir, { recursive: true, mode: 0o700 });
  NodeFS.mkdirSync(NodePath.dirname(config.statusFile), { recursive: true, mode: 0o700 });

  const lockPath = config.statusFile + ".lock";
  const acquireLock = () => {
    try {
      NodeFS.writeFileSync(lockPath, String(process.pid), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
      const owner = Number(NodeFS.readFileSync(lockPath, "utf8"));
      if (statusIsLive({ running: true, pid: owner })) {
        throw new Error(
          "Another " + devspaceAppName() + " instance is already using this DevSpace status file.",
          {
            cause: error,
          },
        );
      }
      NodeFS.rmSync(lockPath, { force: true });
      NodeFS.writeFileSync(lockPath, String(process.pid), { flag: "wx", mode: 0o600 });
    }
  };
  acquireLock();

  const previous = readStatus(config.statusFile);
  if (statusIsLive(previous)) {
    NodeFS.rmSync(lockPath, { force: true });
    throw new Error(
      "Another " + devspaceAppName() + " instance is already using this DevSpace status file.",
    );
  }

  const native = createNativeMcp({
    endpoint: new URL("/mcp", options.origin).href,
    issue: options.issue,
  });
  const harness = createHarness({ config, call: native.call });
  const startedAt = new Date().toISOString();
  const startId = processStartId(process.pid);
  let stopped = false;
  let activeThreads = 0;
  let activityKnown = false;
  let inFlight = 0;
  let mcpPort = config.mcpPort;
  let timer: NodeJS.Timeout | undefined;
  let polling = false;

  const redact = (text: string, tokens: string[]) => redactSecrets(text, tokens);

  const status = () => ({
    schemaVersion: 1,
    appId: DEVSPACE_CODE_APP_ID,
    displayName: release.displayName,
    brandSlug: release.brandSlug,
    ready: !stopped,
    running: !stopped,
    idle: !stopped && activityKnown && activeThreads === 0 && inFlight === 0,
    inUse: !stopped && (!activityKnown || activeThreads > 0 || inFlight > 0),
    activeThreads,
    pid: stopped ? null : process.pid,
    processStartId: stopped ? null : startId,
    mode: config.mode,
    port: options.serverPort,
    url: options.origin,
    mcpPort,
    mcpUrl:
      "http://" +
      (config.mcpHost === "0.0.0.0" || config.mcpHost === "::"
        ? "127.0.0.1"
        : config.mcpHost.includes(":")
          ? "[" + config.mcpHost + "]"
          : config.mcpHost) +
      ":" +
      mcpPort +
      "/mcp",
    workspacesDir: config.workspacesDir,
    version: release.version,
    release,
    startedAt,
    updatedAt: new Date().toISOString(),
    stoppedAt: stopped ? new Date().toISOString() : null,
  });

  const write = () => {
    atomicWriteJson(config.statusFile, status());
  };

  let token: string;
  try {
    token = resolveMcpToken(config);
  } catch (error) {
    NodeFS.rmSync(lockPath, { force: true });
    throw error;
  }
  const expected = digest("Bearer " + token);

  const server = NodeHttp.createServer((request, response) => {
    void (async () => {
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      if (request.headers.origin !== undefined) {
        reply(response, 403, { error: "Browser origins are not allowed." });
        return;
      }
      const authorization = request.headers.authorization ?? "";
      if (!NodeCrypto.timingSafeEqual(digest(authorization), expected)) {
        response.setHeader("www-authenticate", "Bearer");
        reply(response, 401, { error: "Unauthorized." });
        return;
      }
      if (path === "/health" && request.method === "GET") {
        reply(response, stopped ? 503 : 200, status());
        return;
      }
      if (path !== "/mcp") {
        reply(response, 404, { error: "Not found." });
        return;
      }
      if (request.method !== "POST") {
        response.setHeader("allow", "POST");
        reply(response, 405);
        return;
      }
      if (stopped) {
        reply(response, 503, { error: devspaceAppName() + " is stopping." });
        return;
      }
      let message: unknown;
      try {
        const body = await readBody(request);
        message = JSON.parse(body);
      } catch (error) {
        const tooLarge = error instanceof HarnessError;
        reply(response, tooLarge ? 413 : 400, {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32700,
            message: tooLarge ? "Request body is too large." : "Parse error.",
          },
        });
        return;
      }
      if (!isRecord(message) || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
        reply(response, 400, {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32600, message: "Invalid request." },
        });
        return;
      }
      if (message.id === undefined) {
        reply(response, 202);
        return;
      }
      const id = message.id;
      const success = (result: unknown) => reply(response, 200, { jsonrpc: "2.0", id, result });
      const params = isRecord(message.params) ? message.params : {};
      switch (message.method) {
        case "initialize": {
          const requested = params.protocolVersion;
          success({
            protocolVersion:
              typeof requested === "string" && PROTOCOLS.includes(requested)
                ? requested
                : "2025-06-18",
            capabilities: { tools: { listChanged: false } },
            serverInfo: {
              name: "devspace-g3code",
              title: release.displayName,
              version: release.version,
            },
          });
          return;
        }
        case "ping":
          success({});
          return;
        case "tools/list":
          success({ tools: HARNESS_TOOLS });
          return;
        case "tools/call": {
          if (typeof params.name !== "string") {
            reply(response, 200, {
              jsonrpc: "2.0",
              id,
              error: { code: -32602, message: "Tool name is required." },
            });
            return;
          }
          inFlight++;
          try {
            const result = await harness(params.name, params.arguments);
            const text = redact(JSON.stringify(result ?? null), [token, config.token]);
            const safe: unknown = JSON.parse(text);
            success({
              content: [{ type: "text", text }],
              ...(isRecord(safe) ? { structuredContent: safe } : {}),
            });
          } catch (error) {
            const message =
              error instanceof Error
                ? error.message
                : "The " + devspaceAppName() + " tool call failed.";
            success({
              isError: true,
              content: [{ type: "text", text: redact(message, [token, config.token]) }],
            });
          } finally {
            inFlight--;
          }
          return;
        }
        default:
          reply(response, 200, {
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: "Method not found." },
          });
      }
    })().catch(() => {
      reply(response, 500, { error: "Internal server error." });
    });
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(config.mcpPort, config.mcpHost, () => {
        server.off("error", reject);
        resolve();
      });
    });
    const address = server.address();
    if (address && typeof address !== "string") mcpPort = address.port;
    write();
  } catch (error) {
    server.close();
    NodeFS.rmSync(lockPath, { force: true });
    throw error;
  }

  const poll = async () => {
    if (polling || stopped) return;
    polling = true;
    try {
      const page = await native.call("t3_thread_list", {
        allProjects: true,
        statuses: ACTIVE,
        limit: 1,
      });
      if (isRecord(page) && typeof page.total === "number") {
        activeThreads = page.total;
        activityKnown = true;
      } else {
        activityKnown = false;
      }
    } catch {
      activityKnown = false;
    } finally {
      polling = false;
    }
  };

  const onExit = () => {
    stopped = true;
    try {
      const current = readStatus(config.statusFile);
      if (!current || current.pid === process.pid || current.pid === null) write();
    } catch {
      // The process is already exiting.
    }
    try {
      if (NodeFS.readFileSync(lockPath, "utf8") === String(process.pid)) {
        NodeFS.rmSync(lockPath, { force: true });
      }
    } catch {
      // The lock may already have been removed.
    }
  };
  process.once("exit", onExit);

  timer = setInterval(() => {
    if (stopped) return;
    try {
      write();
    } catch {
      options.warn?.("Failed to write the DevSpace status file.");
    }
    void poll();
  }, 2_000);
  timer.unref();
  void poll();

  let closing: Promise<void> | undefined;
  return () => {
    closing ??= (async () => {
      stopped = true;
      if (timer) clearInterval(timer);
      process.removeListener("exit", onExit);
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      server.closeAllConnections();
      try {
        await native.close();
      } finally {
        await closed;
        onExit();
      }
    })();
    return closing;
  };
}
