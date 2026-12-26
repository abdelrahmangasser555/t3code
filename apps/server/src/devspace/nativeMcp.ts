import { isRecord } from "./config.ts";
import { HarnessError, type NativeCall } from "./harness.ts";
import { devspaceAppName } from "@t3tools/shared/devspaceBrand";

export interface NativeSession {
  readonly token: string;
  readonly expiresAt: number;
  readonly revoke: () => Promise<void>;
}

class Unauthorized extends Error {}

export function parseMcpResponse(text: string, contentType: string, id: unknown): unknown {
  const payloads: unknown[] = [];
  if (contentType.includes("text/event-stream")) {
    for (const event of text.replaceAll("\r\n", "\n").split("\n\n")) {
      const data = event
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n");
      if (data) payloads.push(JSON.parse(data));
    }
  } else if (text.trim()) {
    payloads.push(JSON.parse(text));
  }
  return payloads.flat().find((payload) => isRecord(payload) && payload.id === id);
}

export function createNativeMcp(options: {
  readonly endpoint: string;
  readonly issue: () => Promise<NativeSession>;
}): { readonly call: NativeCall; readonly close: () => Promise<void> } {
  interface Connection {
    readonly session: NativeSession;
    transportId: string | null;
    protocol: string;
    closed: boolean;
  }
  let connection: Promise<Connection> | undefined;
  let nextId = 0;
  let stopped = false;
  const abort = new AbortController();

  const headers = (current: Connection): Record<string, string> => ({
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: "Bearer " + current.session.token,
    ...(current.transportId ? { "mcp-session-id": current.transportId } : {}),
    "mcp-protocol-version": current.protocol,
  });

  const send = async (current: Connection, method: string, params?: unknown) => {
    const notification = method.startsWith("notifications/");
    const id = ++nextId;
    const response = await fetch(options.endpoint, {
      method: "POST",
      headers: headers(current),
      body: JSON.stringify({
        jsonrpc: "2.0",
        ...(notification ? {} : { id }),
        method,
        ...(params === undefined ? {} : { params }),
      }),
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(120_000)]),
      redirect: "error",
    });
    current.transportId = response.headers.get("mcp-session-id") ?? current.transportId;
    if (response.status === 401) {
      await response.body?.cancel();
      throw new Unauthorized(devspaceAppName() + " rejected the internal MCP session.");
    }
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 404 && connection === connecting) connection = undefined;
      throw new HarnessError(
        devspaceAppName() + " MCP endpoint responded with HTTP " + response.status + ".",
      );
    }
    const text = await response.text();
    if (notification) return undefined;
    const payload = parseMcpResponse(text, response.headers.get("content-type") ?? "", id);
    if (!isRecord(payload))
      throw new HarnessError(devspaceAppName() + " returned an invalid MCP response.");
    if (isRecord(payload.error)) {
      throw new HarnessError(
        typeof payload.error.message === "string"
          ? payload.error.message
          : devspaceAppName() + " rejected the MCP request.",
      );
    }
    return payload.result;
  };

  let connecting: Promise<Connection> | undefined;

  const end = async (current: Connection) => {
    if (current.closed) return;
    current.closed = true;
    try {
      if (current.transportId) {
        const response = await fetch(options.endpoint, {
          method: "DELETE",
          headers: headers(current),
          signal: AbortSignal.timeout(2_000),
          redirect: "error",
        });
        await response.body?.cancel();
      }
    } catch {
      // Revoking the credential below still ends access.
    } finally {
      await current.session.revoke().catch(() => undefined);
    }
  };

  const connect = async (): Promise<Connection> => {
    if (stopped) throw new HarnessError(devspaceAppName() + " is stopping.");
    if (connection) {
      const existing = connection;
      const current = await existing;
      if (current.session.expiresAt - Date.now() > 60_000) return current;
      if (connection === existing) connection = undefined;
      // Existing calls may still use the old session; let it expire naturally only briefly.
      setTimeout(() => void end(current), 120_000).unref();
    }
    if (connection) return connection;
    const created = (async () => {
      const session = await options.issue();
      const current: Connection = {
        session,
        transportId: null,
        protocol: "2025-06-18",
        closed: false,
      };
      try {
        const result = await send(current, "initialize", {
          protocolVersion: current.protocol,
          capabilities: {},
          clientInfo: { name: "devspace-g3code", version: "1.0.0" },
        });
        if (isRecord(result) && typeof result.protocolVersion === "string") {
          current.protocol = result.protocolVersion;
        }
        await send(current, "notifications/initialized");
        return current;
      } catch (error) {
        await end(current);
        throw error;
      }
    })();
    connection = created;
    connecting = created;
    try {
      return await created;
    } catch (error) {
      if (connection === created) connection = undefined;
      throw error;
    }
  };

  // Serialize connection setup so concurrent callers share one session.
  let setup: Promise<unknown> = Promise.resolve();
  const getConnection = () => {
    const next = setup.then(connect, connect);
    setup = next.catch(() => undefined);
    return next;
  };

  const call: NativeCall = async (tool, args) => {
    let result: unknown;
    for (let attempt = 0; ; attempt++) {
      const current = await getConnection();
      try {
        result = await send(current, "tools/call", { name: tool, arguments: args });
        break;
      } catch (error) {
        if (!(error instanceof Unauthorized) || attempt > 0) throw error;
        const existing = connection;
        if (
          existing &&
          (await existing.catch(() => undefined)) === current &&
          connection === existing
        ) {
          connection = undefined;
        }
        await end(current);
      }
    }
    if (!isRecord(result))
      throw new HarnessError(devspaceAppName() + " returned an invalid tool result.");
    const text = Array.isArray(result.content)
      ? result.content
          .filter((part): part is Record<string, unknown> => isRecord(part))
          .map((part) => (typeof part.text === "string" ? part.text : ""))
          .filter(Boolean)
          .join("\n")
      : "";
    if (result.isError === true) {
      let message = text || "The " + devspaceAppName() + " tool call failed.";
      try {
        const parsed: unknown = JSON.parse(text);
        if (isRecord(parsed) && typeof parsed.message === "string") message = parsed.message;
      } catch {
        // Plain-text tool errors are already readable.
      }
      throw new HarnessError(message);
    }
    if (result.structuredContent !== undefined) return result.structuredContent;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new HarnessError(devspaceAppName() + " returned an unexpected tool result.");
    }
  };

  return {
    call,
    close: async () => {
      stopped = true;
      abort.abort();
      await setup.catch(() => undefined);
      const current = connection ? await connection.catch(() => undefined) : undefined;
      connection = undefined;
      if (current) await end(current);
    },
  };
}
