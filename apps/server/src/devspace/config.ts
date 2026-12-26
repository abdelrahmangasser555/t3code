import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export type Env = Readonly<Record<string, string | undefined>>;

export const CLAUDE_INSTANCE = "devspace-claude";
export const CODEX_INSTANCE = "devspace-codex";

export interface DevspaceConfig {
  readonly mode: "pooled" | "personal";
  readonly baseDir: string;
  readonly workspacesDir: string;
  readonly statusFile: string;
  readonly proxyUrl: string;
  readonly token: string;
  readonly mcpToken: string;
  readonly mcpHost: string;
  readonly mcpPort: number;
  readonly mcpAccess:
    | "read-only"
    | "approval-required"
    | "auto-accept-edits"
    | "auto"
    | "full-access";
  readonly claudeHome: string;
  readonly codexHome: string;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const get = (env: Env, name: string): string => env[name]?.trim() ?? "";

export function devspaceEnabled(env: Env = process.env): boolean {
  return env.T3CODE_DEVSPACE === "1" || env.G3CODE_DEVSPACE === "1";
}

export function httpUrl(value: string, name: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} must be an http:// or https:// URL.`);
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      `${name} must be an http:// or https:// URL without credentials, query, or fragment.`,
    );
  }
  return value.replace(/\/+$/, "");
}

function readSecret(env: Env, name: string): string {
  const direct = get(env, name);
  const file = get(env, `${name}_FILE`);
  if (direct && file) throw new Error(`Set only one of ${name} and ${name}_FILE.`);
  if (!file) return direct;
  let value: string;
  try {
    value = NodeFS.readFileSync(file, "utf8").trim();
  } catch {
    throw new Error(`${name}_FILE could not be read.`);
  }
  if (!value) throw new Error(`${name}_FILE is empty.`);
  if (/[\r\n]/.test(value)) throw new Error(`${name}_FILE must contain a single token.`);
  return value;
}

let resolvedBaseDir: string | undefined;

export function rememberDevspaceBaseDir(baseDir: string): string {
  if (devspaceEnabled()) resolvedBaseDir = baseDir;
  return baseDir;
}

function modeOf(env: Env): "pooled" | "personal" {
  const mode = get(env, "DEVSPACE_SUBSCRIPTION_MODE");
  if (mode === "pooled" || mode === "personal") return mode;
  if (mode) throw new Error("DEVSPACE_SUBSCRIPTION_MODE must be pooled or personal.");
  return get(env, "DEVSPACE_AI_PROXY_URL") ? "pooled" : "personal";
}

export function defaultDevspaceBaseDir(env: Env = process.env): string {
  if (modeOf(env) === "pooled") {
    return NodePath.join(
      NodePath.resolve(get(env, "DEVSPACE_WORKSPACES_DIR") || "/workspaces"),
      ".g3code",
    );
  }
  return NodePath.join(NodeOS.homedir(), ".g3code");
}

export function readDevspaceConfig(env: Env = process.env): DevspaceConfig | null {
  if (!devspaceEnabled(env)) return null;
  const mode = modeOf(env);
  const workspacesDir = NodePath.resolve(
    get(env, "DEVSPACE_WORKSPACES_DIR") || (mode === "pooled" ? "/workspaces" : process.cwd()),
  );
  const explicitBase = get(env, "T3CODE_HOME");
  const baseDir =
    env === process.env && resolvedBaseDir
      ? resolvedBaseDir
      : explicitBase
        ? NodePath.resolve(explicitBase)
        : defaultDevspaceBaseDir(env);
  const proxyUrl =
    mode === "pooled" ? httpUrl(get(env, "DEVSPACE_AI_PROXY_URL"), "DEVSPACE_AI_PROXY_URL") : "";
  const token = mode === "pooled" ? readSecret(env, "DEVSPACE_TOKEN") : "";
  if (mode === "pooled" && !token) {
    throw new Error("DEVSPACE_TOKEN or DEVSPACE_TOKEN_FILE is required in pooled mode.");
  }
  const dedicatedMcpToken = readSecret(env, "DEVSPACE_MCP_TOKEN");
  const mcpHost = get(env, "DEVSPACE_MCP_HOST") || (mode === "pooled" ? "0.0.0.0" : "127.0.0.1");
  const portText = get(env, "DEVSPACE_MCP_PORT") || "3103";
  const mcpPort = Number(portText);
  if (!/^\d+$/.test(portText) || !Number.isInteger(mcpPort) || mcpPort < 0 || mcpPort > 65535) {
    throw new Error("DEVSPACE_MCP_PORT must be an integer from 0 to 65535.");
  }
  const access = get(env, "DEVSPACE_MCP_ACCESS") || "full-access";
  if (
    access !== "read-only" &&
    access !== "approval-required" &&
    access !== "auto-accept-edits" &&
    access !== "auto" &&
    access !== "full-access"
  ) {
    throw new Error("DEVSPACE_MCP_ACCESS is not a supported permission mode.");
  }
  return {
    mode,
    baseDir,
    workspacesDir,
    statusFile: NodePath.resolve(
      get(env, "DEVSPACE_STATUS_FILE") || NodePath.join(baseDir, "devspace-status-v1.json"),
    ),
    proxyUrl,
    token,
    mcpToken: dedicatedMcpToken || token,
    mcpHost,
    mcpPort,
    mcpAccess: access,
    claudeHome: NodePath.join(baseDir, "devspace", "claude"),
    codexHome: NodePath.join(baseDir, "devspace", "codex"),
  };
}

export function atomicWriteJson(path: string, value: unknown): void {
  atomicWrite(path, `${JSON.stringify(value, null, 2)}\n`);
}

export function atomicWrite(path: string, contents: string): void {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${NodeCryptoRandom()}.tmp`;
  try {
    NodeFS.writeFileSync(temporary, contents, { mode: 0o600, flag: "wx" });
    NodeFS.renameSync(temporary, path);
  } finally {
    NodeFS.rmSync(temporary, { force: true });
  }
}

let counter = 0;
function NodeCryptoRandom(): number {
  counter += 1;
  return counter;
}
