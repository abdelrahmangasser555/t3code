import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { makeManagedSettings } from "../policy/managedSettings.ts";
import { isRecord, readDevspaceConfig } from "./config.ts";
import { createHarness, type NativeCall } from "./harness.ts";
import {
  devspaceClaudeEnvironment,
  devspaceCodexEnvironment,
  devspacePolicyDocument,
  enforceDevspaceLocks,
  hideDevspaceSettings,
} from "./policy.ts";
import { readStatus, statusIsLive } from "./release.ts";
import { startDevspaceRuntime } from "./runtime.ts";

const TOKEN = "devspace_test_user_token";
let temp: string;
let workspaces: string;
let project: string;

beforeEach(() => {
  temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "devspace-test-"));
  workspaces = NodePath.join(temp, "workspaces");
  project = NodePath.join(workspaces, "project");
  NodeFS.mkdirSync(project, { recursive: true });
  for (const key of Object.keys(process.env)) {
    if (
      key.startsWith("DEVSPACE_") ||
      key === "T3CODE_DEVSPACE" ||
      key === "G3CODE_DEVSPACE" ||
      key === "T3CODE_HOME"
    ) {
      vi.stubEnv(key, undefined);
    }
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  NodeFS.rmSync(temp, { recursive: true, force: true });
});

function enable(mode: "pooled" | "personal") {
  vi.stubEnv("T3CODE_DEVSPACE", "1");
  vi.stubEnv("DEVSPACE_SUBSCRIPTION_MODE", mode);
  vi.stubEnv("DEVSPACE_WORKSPACES_DIR", workspaces);
  vi.stubEnv("T3CODE_HOME", NodePath.join(workspaces, ".g3code"));
  vi.stubEnv("DEVSPACE_AI_PROXY_URL", "http://127.0.0.1:9999");
  vi.stubEnv("DEVSPACE_TOKEN", TOKEN);
  vi.stubEnv("DEVSPACE_MCP_PORT", "0");
  const config = readDevspaceConfig();
  if (!config) throw new Error("DevSpace should be enabled");
  return config;
}

function git(...args: string[]) {
  NodeChildProcess.execFileSync("git", ["-C", project, ...args], { stdio: "ignore" });
}

function initGit() {
  git("init", "-b", "main");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "commit",
    "--allow-empty",
    "-m",
    "init",
  );
}

describe("DevSpace configuration", () => {
  it("is disabled unless explicitly enabled", () => {
    expect(readDevspaceConfig()).toBeNull();
    const env = { ANTHROPIC_API_KEY: "personal" };
    expect(devspaceClaudeEnvironment({ homePath: "" }, env)).toBe(env);
  });

  it("fails closed when pooled mode has no proxy or token", () => {
    expect(() =>
      readDevspaceConfig({
        T3CODE_DEVSPACE: "1",
        DEVSPACE_SUBSCRIPTION_MODE: "pooled",
        DEVSPACE_TOKEN: TOKEN,
      }),
    ).toThrow("DEVSPACE_AI_PROXY_URL");
    expect(() =>
      readDevspaceConfig({
        G3CODE_DEVSPACE: "1",
        DEVSPACE_SUBSCRIPTION_MODE: "pooled",
        DEVSPACE_AI_PROXY_URL: "http://127.0.0.1:9999",
      }),
    ).toThrow("DEVSPACE_TOKEN");
  });

  it("locks and hides the pooled subscription", () => {
    const config = enable("pooled");
    const document = devspacePolicyDocument(config, undefined);
    const built = makeManagedSettings(document.settings ?? {});
    if (built._tag !== "Valid") throw new Error(built.reason);
    const managed = enforceDevspaceLocks(built.settings, config);
    const current = managed.applyLocks(built.settings.defaults);
    const instances = current.providerInstances as Record<string, unknown>;
    expect(instances["devspace-claude"]).toBeDefined();
    expect(instances["devspace-codex"]).toBeDefined();
    expect(instances.codex).toMatchObject({ enabled: false });
    expect(instances["devspace-claude"]).toMatchObject({
      config: { launchArgs: "--add-dir=/workspaces" },
    });
    expect(JSON.stringify(document)).not.toContain(TOKEN);

    const hidden = hideDevspaceSettings(current);
    expect((hidden.providerInstances as Record<string, unknown>)["devspace-claude"]).toMatchObject({
      config: {},
      environment: [],
    });
    expect(JSON.stringify(hidden)).not.toContain(config.claudeHome);

    const removed = { ...instances };
    delete removed["devspace-claude"];
    const next = { ...current, providerInstances: removed } as typeof current;
    expect(managed.vetWrite(current, next, {})._tag).toBe("Locked");

    const changed = {
      ...current,
      providerInstances: {
        ...instances,
        "devspace-codex": { driver: "codex", enabled: false },
      },
    } as typeof current;
    expect(managed.vetWrite(current, changed, {})._tag).toBe("Locked");

    const echoed = managed.vetWrite(current, hidden, {
      providerInstances: hidden.providerInstances,
    });
    expect(echoed._tag).toBe("Allowed");
    if (echoed._tag === "Allowed") {
      expect(echoed.settings.providerInstances).not.toHaveProperty("devspace-claude");
    }
  });

  it("routes pooled providers through the proxy and removes competing credentials", () => {
    const config = enable("pooled");
    devspacePolicyDocument(config, undefined);
    const claude = devspaceClaudeEnvironment(
      { homePath: config.claudeHome },
      {
        ANTHROPIC_API_KEY: "other",
        ANTHROPIC_BASE_URL: "https://example.com",
        DEVSPACE_TOKEN: TOKEN,
      },
    );
    expect(claude.ANTHROPIC_BASE_URL).toBe("http://127.0.0.1:9999/anthropic");
    expect(claude.ANTHROPIC_AUTH_TOKEN).toBe(TOKEN);
    expect(claude.ANTHROPIC_API_KEY).toBeUndefined();
    expect(claude.DEVSPACE_TOKEN).toBeUndefined();

    const codex = devspaceCodexEnvironment(
      { homePath: config.codexHome },
      { OPENAI_API_KEY: "other" },
    );
    expect(codex.DEVSPACE_CODEX_TOKEN).toBe(TOKEN);
    expect(codex.OPENAI_API_KEY).toBeUndefined();
    const toml = NodeFS.readFileSync(NodePath.join(config.codexHome, "config.toml"), "utf8");
    expect(toml).toContain("http://127.0.0.1:9999/codex/v1");
    expect(toml).not.toContain(TOKEN);

    const other = devspaceClaudeEnvironment(
      { homePath: NodePath.join(temp, "other") },
      { DEVSPACE_TOKEN: TOKEN },
    );
    expect(other.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(other.DEVSPACE_TOKEN).toBeUndefined();
  });

  it("leaves personal providers under the user's control", () => {
    const config = enable("personal");
    const document = devspacePolicyDocument(config, undefined);
    expect(document.settings?.["providerInstances.devspace-claude"]).toBeUndefined();
    const env = { ANTHROPIC_API_KEY: "personal" };
    expect(devspaceClaudeEnvironment({ homePath: "" }, env)).toBe(env);
    expect(devspaceCodexEnvironment({ homePath: "" }, env)).toBe(env);
    expect(config.mcpHost).toBe("127.0.0.1");
  });

  it("honours workspace root, skills, brain, and MCP gateway env", () => {
    const config = readDevspaceConfig({
      T3CODE_DEVSPACE: "1",
      DEVSPACE_SUBSCRIPTION_MODE: "personal",
      WORKSPACE_ROOT: workspaces,
      DEVSPACE_SKILLS_DIR: "/workspaces/.devspace/skills",
      DEVSPACE_BRAIN_DIR: "/workspaces/.devspace/brain",
      MCP_GATEWAY_URL: "http://127.0.0.1:3200/mcp",
    });
    expect(config?.workspacesDir).toBe(NodePath.resolve(workspaces));
    expect(config?.skillsDir).toBe(NodePath.join(workspaces, ".devspace", "skills"));
    expect(config?.brainDir).toBe(NodePath.join(workspaces, ".devspace", "brain"));
    expect(config?.mcpGatewayUrl).toBe("http://127.0.0.1:3200/mcp");
  });

  it("does not treat a dsh_ handoff ticket as the pooled provider token", () => {
    const config = readDevspaceConfig({
      T3CODE_DEVSPACE: "1",
      DEVSPACE_SUBSCRIPTION_MODE: "pooled",
      DEVSPACE_AI_PROXY_URL: "http://127.0.0.1:9999",
      DEVSPACE_TOKEN: "dsh_once_only_ticket",
    });
    expect(config?.token).toBe("");
    expect(config?.mcpToken).toBe("");
  });

  it("accepts matching DEVSPACE_TOKEN and DEVSPACE_TOKEN_FILE", () => {
    const file = NodePath.join(temp, "token");
    NodeFS.writeFileSync(file, TOKEN, { mode: 0o600 });
    const config = readDevspaceConfig({
      T3CODE_DEVSPACE: "1",
      DEVSPACE_SUBSCRIPTION_MODE: "pooled",
      DEVSPACE_AI_PROXY_URL: "http://127.0.0.1:9999",
      DEVSPACE_TOKEN: TOKEN,
      DEVSPACE_TOKEN_FILE: file,
    });
    expect(config?.token).toBe(TOKEN);
  });

  it("requires mode 0600 when the token file holds a dsh_ ticket", () => {
    const file = NodePath.join(temp, "dsh");
    NodeFS.writeFileSync(file, "dsh_once_only_ticket", { mode: 0o644 });
    NodeFS.chmodSync(file, 0o644);
    expect(() =>
      readDevspaceConfig({
        T3CODE_DEVSPACE: "1",
        DEVSPACE_SUBSCRIPTION_MODE: "personal",
        DEVSPACE_TOKEN_FILE: file,
      }),
    ).toThrow("0600");
  });

  it("registers the MCP gateway without writing the user token into the policy document", () => {
    vi.stubEnv("DEVSPACE_MCP_GATEWAY_URL", "http://127.0.0.1:3200/mcp");
    const config = enable("pooled");
    const document = devspacePolicyDocument(config, undefined);
    expect(JSON.stringify(document)).not.toContain(TOKEN);
    expect(document.settings?.["mcpServers.devspace"]).toMatchObject({
      value: {
        enabled: true,
        transport: { type: "http", url: "http://127.0.0.1:3200/mcp", headers: [] },
      },
      locked: true,
    });
    const built = makeManagedSettings(document.settings ?? {});
    if (built._tag !== "Valid") throw new Error(built.reason);
    const managed = enforceDevspaceLocks(built.settings, config);
    const current = managed.applyLocks(built.settings.defaults);
    const gateway = current.mcpServers.devspace;
    expect(gateway).toMatchObject({
      enabled: true,
      transport: { type: "http", url: "http://127.0.0.1:3200/mcp" },
    });
    expect(JSON.stringify(gateway)).toContain(TOKEN);
    const hidden = hideDevspaceSettings(current);
    expect(JSON.stringify(hidden.mcpServers.devspace)).not.toContain(TOKEN);
  });
});

function fakeNative() {
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  let registered = false;
  let count = 0;
  const call: NativeCall = async (tool, args) => {
    calls.push({ tool, args });
    switch (tool) {
      case "t3_project_list":
        return {
          projects: registered ? [{ id: "p1", workspaceRoot: project }] : [],
          nextCursor: null,
        };
      case "t3_project_create":
        registered = true;
        return { id: "p1", workspaceRoot: args.workspaceRoot };
      case "t3_thread_launch":
        count++;
        return { threadId: "t" + count, projectId: "p1", runId: "r" + count, status: "starting" };
      case "t3_thread_list":
        return {
          threads: [
            { threadId: "t1", projectId: "p1" },
            { threadId: "outside", projectId: "other" },
          ],
          nextCursor: null,
          total: 2,
        };
      case "t3_thread_read":
        return {
          thread: {
            threadId: args.threadId,
            projectId: args.threadId === "outside" ? "other" : "p1",
            status: "idle",
          },
        };
      case "t3_thread_send":
        return { threadId: args.threadId, status: "queued" };
      default:
        throw new Error("Unexpected tool " + tool);
    }
  };
  return { call, calls };
}

describe("DevSpace MCP harness", () => {
  it("creates parallel worktree threads and dispatches follow-up prompts", async () => {
    initGit();
    const config = enable("pooled");
    const native = fakeNative();
    const harness = createHarness({ config, call: native.call });
    const results = await Promise.all([
      harness("create_thread", { project: "project", prompt: "First task", branch: "work/one" }),
      harness("create_thread", {
        project: "project",
        prompt: "Second task",
        provider: "codex",
        worktree: "main",
      }),
    ]);
    expect(results).toHaveLength(2);
    expect(native.calls.filter((call) => call.tool === "t3_project_create")).toHaveLength(1);
    const launches = native.calls.filter((call) => call.tool === "t3_thread_launch");
    expect(launches).toHaveLength(2);
    const strategies = launches.map((call) => call.args.workspaceStrategy);
    expect(strategies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: "worktree", branch: "work/one" }),
        expect.objectContaining({ type: "worktree", baseRef: "main" }),
      ]),
    );
    expect(
      launches.some((call) => {
        const selection = call.args.modelSelection;
        return isRecord(selection) && selection.instanceId === "devspace-codex";
      }),
    ).toBe(true);

    await harness("send_prompt", { threadId: "t1", prompt: "Continue" });
    expect(native.calls.at(-1)).toEqual({
      tool: "t3_thread_send",
      args: { threadId: "t1", message: "Continue", mode: "queue" },
    });
    await expect(harness("get_thread_status", { threadId: "t1" })).resolves.toMatchObject({
      thread: { status: "idle" },
    });
    await expect(harness("list_threads", {})).resolves.toMatchObject({
      threads: [{ threadId: "t1", projectId: "p1" }],
    });
    await expect(harness("send_prompt", { threadId: "outside", prompt: "No" })).rejects.toThrow(
      "not in the DevSpace workspaces",
    );
  });

  it("rejects paths and symlinks outside the shared workspaces", async () => {
    const config = enable("personal");
    const native = fakeNative();
    const harness = createHarness({ config, call: native.call });
    NodeFS.symlinkSync(temp, NodePath.join(workspaces, "escape"));
    await expect(harness("create_thread", { project: ".." })).rejects.toThrow("inside");
    await expect(harness("create_thread", { project: "escape" })).rejects.toThrow("inside");
    await expect(harness("create_thread", { project: "project", worktree: true })).rejects.toThrow(
      "git repository",
    );
    await harness("create_thread", { project: "project" });
    const launch = native.calls.find((call) => call.tool === "t3_thread_launch");
    expect(launch?.args.workspaceStrategy).toEqual({ type: "root" });
  });

  it("refuses writes in read-only mode", async () => {
    enable("personal");
    vi.stubEnv("DEVSPACE_MCP_ACCESS", "read-only");
    const config = readDevspaceConfig();
    if (!config) throw new Error("DevSpace should be enabled");
    const harness = createHarness({ config, call: fakeNative().call });
    await expect(harness("create_thread", { project: "project" })).rejects.toThrow("read-only");
  });
});

describe("DevSpace runtime", () => {
  it("serves authenticated MCP, writes status, and clears it on stop", async () => {
    const config = enable("personal");
    const native = fakeNative();
    const upstream = NodeHttp.createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => {
        body += String(chunk);
      });
      request.on("end", () => {
        if (request.method === "DELETE" || !body) {
          response.writeHead(204).end();
          return;
        }
        const message: unknown = JSON.parse(body);
        if (!isRecord(message)) {
          response.writeHead(400).end();
          return;
        }
        if (message.id === undefined) {
          response.writeHead(202).end();
          return;
        }
        const respond = (result: unknown) => {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
        };
        if (message.method === "initialize") {
          respond({ protocolVersion: "2025-06-18" });
        } else if (message.method === "tools/call" && isRecord(message.params)) {
          const params = message.params;
          void native
            .call(String(params.name), isRecord(params.arguments) ? params.arguments : {})
            .then((structuredContent) => respond({ structuredContent, content: [] }));
        }
      });
    });
    await new Promise<void>((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const address = upstream.address();
    if (!address || typeof address === "string") throw new Error("No upstream address");
    let revoked = false;
    let stop: (() => Promise<void>) | undefined;
    try {
      stop = await startDevspaceRuntime({
        config,
        origin: "http://127.0.0.1:" + address.port,
        serverPort: address.port,
        issue: async () => ({
          token: "internal_test_token",
          expiresAt: Number.MAX_SAFE_INTEGER,
          revoke: async () => {
            revoked = true;
          },
        }),
      });
      const status = readStatus(config.statusFile);
      expect(status).toMatchObject({
        running: true,
        ready: true,
        pid: process.pid,
        mode: "personal",
      });
      expect(statusIsLive(status)).toBe(true);
      expect(JSON.stringify(status)).not.toContain(TOKEN);
      await expect(
        startDevspaceRuntime({
          config,
          origin: "http://127.0.0.1:" + address.port,
          serverPort: address.port,
          issue: async () => {
            throw new Error("unused");
          },
        }),
      ).rejects.toThrow("already");

      const url = String(status?.mcpUrl);
      const token = NodeFS.readFileSync(
        NodePath.join(config.baseDir, "devspace", "mcp-token"),
        "utf8",
      ).trim();
      const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
      const denied = await fetch(url, { method: "POST", body });
      expect(denied.status).toBe(401);
      const allowed = await fetch(url, {
        method: "POST",
        headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body,
      });
      const listed: unknown = await allowed.json();
      expect(JSON.stringify(listed)).toContain("create_thread");

      await stop();
      stop = undefined;
      expect(readStatus(config.statusFile)).toMatchObject({
        running: false,
        ready: false,
        pid: null,
      });
      expect(revoked).toBe(true);
    } finally {
      if (stop) await stop();
      upstream.closeAllConnections();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it("treats a dead process as stopped", () => {
    expect(statusIsLive({ running: true, pid: 2_147_483_647 })).toBe(false);
    expect(statusIsLive({ running: false, pid: process.pid })).toBe(false);
  });
});
