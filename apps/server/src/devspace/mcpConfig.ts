import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { atomicWrite, atomicWriteJson, type DevspaceConfig, httpUrl, isRecord } from "./config.ts";
import { isHandoffTicket } from "./redact.ts";

export interface AppMcpConfigResponse {
  readonly appId: string;
  readonly gatewayUrl: string;
  readonly token: string;
  readonly tokenEnv?: string | undefined;
  readonly claudeCode?:
    | {
        readonly mcpServers: Record<
          string,
          {
            readonly type: "http";
            readonly url: string;
            readonly headers: Record<string, string>;
          }
        >;
      }
    | undefined;
  readonly codex?:
    | {
        readonly toml: string;
        readonly url: string;
        readonly bearerTokenEnvVar: string;
      }
    | undefined;
  readonly cursor?:
    | {
        readonly mcpServers: Record<
          string,
          {
            readonly url: string;
            readonly headers: Record<string, string>;
          }
        >;
      }
    | undefined;
  readonly skillsDir?: string | undefined;
}

export type FetchLike = (
  input: string,
  init: { readonly method: string; readonly headers: Record<string, string> },
) => Promise<{
  readonly ok: boolean;
  readonly status: number;
  readonly json: () => Promise<unknown>;
}>;

export interface SyncMcpConfigResult {
  readonly ok: boolean;
  readonly gatewayUrl?: string;
  readonly token?: string;
  readonly error?: string;
}

let activeMcpConfig: AppMcpConfigResponse | undefined;

export function currentDevspaceMcpConfig(): AppMcpConfigResponse | undefined {
  return activeMcpConfig;
}

export function resetDevspaceMcpConfig(): void {
  activeMcpConfig = undefined;
}

function parseAppMcpConfig(value: unknown): AppMcpConfigResponse | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.gatewayUrl !== "string" || typeof value.token !== "string") return undefined;
  if (!value.gatewayUrl.trim() || !value.token.trim()) return undefined;
  const gatewayUrl = httpUrl(value.gatewayUrl.trim(), "gatewayUrl");
  return {
    appId: typeof value.appId === "string" ? value.appId : "g3-code",
    gatewayUrl,
    token: value.token.trim(),
    ...(typeof value.tokenEnv === "string" ? { tokenEnv: value.tokenEnv } : {}),
    ...(isRecord(value.claudeCode) && isRecord(value.claudeCode.mcpServers)
      ? {
          claudeCode: value.claudeCode as AppMcpConfigResponse["claudeCode"],
        }
      : {}),
    ...(isRecord(value.codex) &&
    typeof value.codex.toml === "string" &&
    typeof value.codex.url === "string"
      ? {
          codex: value.codex as AppMcpConfigResponse["codex"],
        }
      : {}),
    ...(isRecord(value.cursor) && isRecord(value.cursor.mcpServers)
      ? {
          cursor: value.cursor as AppMcpConfigResponse["cursor"],
        }
      : {}),
    ...(typeof value.skillsDir === "string" ? { skillsDir: value.skillsDir } : {}),
  };
}

function sameOrigin(url: string, gatewayOrigin: string): boolean {
  try {
    return new URL(url).origin === gatewayOrigin;
  } catch {
    return false;
  }
}

function filterGatewayServers<T extends { readonly url: string }>(
  servers: Record<string, T>,
  gatewayOrigin: string,
): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [name, entry] of Object.entries(servers)) {
    if (entry && typeof entry.url === "string" && sameOrigin(entry.url, gatewayOrigin)) {
      out[name] = entry;
    }
  }
  return out;
}

/** Replace any existing [mcp_servers.devspace*] sections with the freshly generated Codex TOML. */
export function mergeCodexMcpToml(existingToml: string, mcpToml: string): string {
  const lines = existingToml.replaceAll("\r\n", "\n").split("\n");
  const kept: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      const section = trimmed.slice(1, -1).trim();
      skipping = section === "mcp_servers.devspace" || section.startsWith("mcp_servers.devspace-");
    }
    if (!skipping) kept.push(line);
  }
  while (kept.length > 0 && kept[kept.length - 1]?.trim() === "") kept.pop();
  const body = kept.join("\n");
  const block = mcpToml.trim();
  return body ? `${body}\n\n${block}\n` : `${block}\n`;
}

export function applyDevspaceMcpConfig(options: {
  readonly config: DevspaceConfig;
  readonly mcpConfig: AppMcpConfigResponse;
  readonly env?: NodeJS.ProcessEnv;
}): void {
  const { config, mcpConfig } = options;
  const env = options.env ?? process.env;
  const gatewayOrigin = new URL(mcpConfig.gatewayUrl).origin;

  // 1. Export per-app token for this process only.
  env[mcpConfig.tokenEnv || "DEVSPACE_TOKEN"] = mcpConfig.token;
  env.DEVSPACE_TOKEN = mcpConfig.token;
  env.DEVSPACE_MCP_GATEWAY_URL = mcpConfig.gatewayUrl;

  // 2. Write Claude MCP servers into CLAUDE_CONFIG_DIR/.claude.json (gateway-only).
  NodeFS.mkdirSync(config.claudeHome, { recursive: true, mode: 0o700 });
  const claudeStatePath = NodePath.join(config.claudeHome, ".claude.json");
  let claudeState: Record<string, unknown> = {};
  if (NodeFS.existsSync(claudeStatePath)) {
    try {
      const parsed = JSON.parse(NodeFS.readFileSync(claudeStatePath, "utf8")) as unknown;
      if (isRecord(parsed)) claudeState = parsed;
    } catch {
      claudeState = {};
    }
  }
  const claudeServers = mcpConfig.claudeCode
    ? filterGatewayServers(mcpConfig.claudeCode.mcpServers, gatewayOrigin)
    : {
        devspace: {
          type: "http" as const,
          url: mcpConfig.gatewayUrl,
          headers: { Authorization: `Bearer ${mcpConfig.token}` },
        },
      };
  const existingClaudeMcp = isRecord(claudeState.mcpServers) ? claudeState.mcpServers : {};
  claudeState.mcpServers = {
    ...existingClaudeMcp,
    ...claudeServers,
  };
  atomicWriteJson(claudeStatePath, claudeState);

  // 3. Merge Codex MCP section into CODEX_HOME/config.toml (gateway-only).
  NodeFS.mkdirSync(config.codexHome, { recursive: true, mode: 0o700 });
  const codexConfigPath = NodePath.join(config.codexHome, "config.toml");
  const existingToml = NodeFS.existsSync(codexConfigPath)
    ? NodeFS.readFileSync(codexConfigPath, "utf8")
    : "";
  const codexBlock =
    mcpConfig.codex?.toml ??
    [
      "[mcp_servers.devspace]",
      `url = ${JSON.stringify(mcpConfig.gatewayUrl)}`,
      `bearer_token_env_var = ${JSON.stringify(mcpConfig.tokenEnv || "DEVSPACE_TOKEN")}`,
    ].join("\n");
  atomicWrite(codexConfigPath, mergeCodexMcpToml(existingToml, codexBlock));

  // 4. Write Cursor MCP config when the workspaces folder exists.
  if (mcpConfig.cursor && NodeFS.existsSync(config.workspacesDir)) {
    const cursorDir = NodePath.join(config.workspacesDir, ".cursor");
    NodeFS.mkdirSync(cursorDir, { recursive: true, mode: 0o700 });
    const cursorServers = filterGatewayServers(mcpConfig.cursor.mcpServers, gatewayOrigin);
    atomicWriteJson(NodePath.join(cursorDir, "mcp.json"), { mcpServers: cursorServers });
  }

  activeMcpConfig = mcpConfig;
}

export async function fetchDevspaceMcpConfig(options: {
  readonly apiUrl: string;
  readonly token: string;
  readonly appId?: string | undefined;
  readonly fetchImpl?: FetchLike | undefined;
}): Promise<AppMcpConfigResponse | null> {
  if (!options.token || isHandoffTicket(options.token)) return null;
  const fetchImpl: FetchLike =
    options.fetchImpl ??
    ((input, init) =>
      fetch(input, {
        method: init.method,
        headers: init.headers,
        signal: AbortSignal.timeout(10_000),
      }));
  const appId = options.appId ?? "g3-code";
  const url = `${options.apiUrl.replace(/\/+$/, "")}/v1/apps/${encodeURIComponent(appId)}/mcp-config`;
  const response = await fetchImpl(url, {
    method: "GET",
    headers: {
      accept: "application/json",
      authorization: `Bearer ${options.token}`,
    },
  });
  if (!response.ok) return null;
  const payload = await response.json();
  return parseAppMcpConfig(payload) ?? null;
}

export async function syncDevspaceMcpConfig(options: {
  readonly config: DevspaceConfig;
  readonly apiUrl?: string;
  readonly token?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly fetchImpl?: FetchLike | undefined;
}): Promise<SyncMcpConfigResult> {
  const env = options.env ?? process.env;
  const rawToken =
    options.token?.trim() || env.DEVSPACE_TOKEN?.trim() || options.config.token.trim();
  if (options.token?.trim() && !isHandoffTicket(options.token.trim())) {
    env.DEVSPACE_TOKEN = options.token.trim();
  }
  if (!rawToken || isHandoffTicket(rawToken)) {
    return { ok: false, error: "No scoped DevSpace token available for MCP config." };
  }
  const apiUrl = options.apiUrl ?? options.config.apiUrl;
  try {
    const mcpConfig = await fetchDevspaceMcpConfig({
      apiUrl,
      token: rawToken,
      fetchImpl: options.fetchImpl,
    });
    if (!mcpConfig) {
      return { ok: false, error: "DevSpace API did not return a valid MCP config." };
    }
    applyDevspaceMcpConfig({ config: options.config, mcpConfig, env });
    return { ok: true, gatewayUrl: mcpConfig.gatewayUrl, token: mcpConfig.token };
  } catch (cause) {
    return {
      ok: false,
      error: cause instanceof Error ? cause.message : "Failed to load DevSpace MCP config.",
    };
  }
}
