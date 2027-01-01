import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { isHandoffTicket } from "./redact.ts";

export type Env = Readonly<Record<string, string | undefined>>;

export const CLAUDE_INSTANCE = "devspace-claude";
export const CODEX_INSTANCE = "devspace-codex";

export interface DevspaceConfig {
  readonly mode: "pooled" | "personal";
  readonly baseDir: string;
  readonly workspacesDir: string;
  readonly skillsDir: string;
  readonly brainDir: string;
  readonly apiUrl: string;
  readonly mcpGatewayUrl: string | undefined;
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

function readTokenFile(path: string, name: string, requireMode0600: boolean): string {
  let stat: NodeFS.Stats;
  try {
    stat = NodeFS.statSync(path);
  } catch {
    throw new Error(`${name}_FILE could not be read.`);
  }
  if (requireMode0600 && (stat.mode & 0o077) !== 0) {
    throw new Error(`${name}_FILE must be mode 0600.`);
  }
  let value: string;
  try {
    value = NodeFS.readFileSync(path, "utf8").trim();
  } catch {
    throw new Error(`${name}_FILE could not be read.`);
  }
  if (!value) throw new Error(`${name}_FILE is empty.`);
  if (/[\r\n]/.test(value)) throw new Error(`${name}_FILE must contain a single token.`);
  return value;
}

function readSecret(env: Env, name: string): string {
  const direct = get(env, name);
  const file = get(env, `${name}_FILE`);
  if (!file) return direct;
  const fromFile = readTokenFile(file, name, false);
  if (direct && fromFile && direct !== fromFile) {
    throw new Error(`Set only one of ${name} and ${name}_FILE.`);
  }
  const value = fromFile || direct;
  if (isHandoffTicket(value)) readTokenFile(file, name, true);
  return value;
}

function scopedToken(value: string): string {
  return isHandoffTicket(value) ? "" : value;
}

export const VIRTUAL_WORKSPACES = "/workspaces";

function resolveMaybeVirtual(workspacesDir: string, value: string, fallback: string): string {
  const path = value || fallback;
  if (path === VIRTUAL_WORKSPACES) return workspacesDir;
  if (path.startsWith(VIRTUAL_WORKSPACES + "/")) {
    return NodePath.resolve(workspacesDir, path.slice(VIRTUAL_WORKSPACES.length + 1));
  }
  return NodePath.resolve(path);
}

function workspacesDirOf(env: Env, mode: "pooled" | "personal"): string {
  const explicit = get(env, "DEVSPACE_WORKSPACES_DIR");
  if (explicit) return NodePath.resolve(explicit);
  const root = get(env, "WORKSPACE_ROOT") || get(env, "DEVSPACE_WORKSPACE_ROOT");
  if (root && root !== VIRTUAL_WORKSPACES) return NodePath.resolve(root);
  return NodePath.resolve(mode === "pooled" ? VIRTUAL_WORKSPACES : process.cwd());
}

function mcpGatewayOf(env: Env): string | undefined {
  const direct = get(env, "DEVSPACE_MCP_GATEWAY_URL") || get(env, "MCP_GATEWAY_URL");
  if (direct) return httpUrl(direct, "DEVSPACE_MCP_GATEWAY_URL");
  const file = get(env, "DEVSPACE_MCP_CONFIG");
  if (!file) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(NodeFS.readFileSync(file, "utf8"));
  } catch {
    throw new Error("DEVSPACE_MCP_CONFIG could not be read as JSON.");
  }
  if (!isRecord(parsed)) throw new Error("DEVSPACE_MCP_CONFIG must contain a JSON object.");
  const servers = isRecord(parsed.mcpServers)
    ? parsed.mcpServers
    : isRecord(parsed.claudeCode) && isRecord(parsed.claudeCode.mcpServers)
      ? parsed.claudeCode.mcpServers
      : undefined;
  const openbot = isRecord(parsed.openbot) ? parsed.openbot.servers : parsed.servers;
  const candidate =
    servers?.devspace ??
    (Array.isArray(openbot)
      ? openbot.find((entry) => isRecord(entry) && entry.name === "devspace")
      : undefined) ??
    (typeof parsed.url === "string" ? parsed : undefined);
  if (!isRecord(candidate) || typeof candidate.url !== "string") {
    throw new Error("DEVSPACE_MCP_CONFIG does not contain a DevSpace MCP gateway URL.");
  }
  return httpUrl(candidate.url, "DEVSPACE_MCP_CONFIG");
}

function apiUrlOf(env: Env): string {
  const value = get(env, "DEVSPACE_API_URL") || get(env, "DEVSPACE_BETTER_AUTH_URL");
  return httpUrl(value || "http://127.0.0.1:3001", "DEVSPACE_API_URL");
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
    return NodePath.join(workspacesDirOf(env, "pooled"), ".g3code");
  }
  return NodePath.join(NodeOS.homedir(), ".g3code");
}

export function readDevspaceConfig(env: Env = process.env): DevspaceConfig | null {
  if (!devspaceEnabled(env)) return null;
  const mode = modeOf(env);
  const workspacesDir = workspacesDirOf(env, mode);
  const explicitBase = get(env, "T3CODE_HOME");
  const baseDir =
    env === process.env && resolvedBaseDir
      ? resolvedBaseDir
      : explicitBase
        ? NodePath.resolve(explicitBase)
        : defaultDevspaceBaseDir(env);
  const proxyUrl =
    mode === "pooled" ? httpUrl(get(env, "DEVSPACE_AI_PROXY_URL"), "DEVSPACE_AI_PROXY_URL") : "";
  const rawToken = readSecret(env, "DEVSPACE_TOKEN");
  const token = mode === "pooled" ? scopedToken(rawToken) : "";
  if (mode === "pooled" && !token && !isHandoffTicket(rawToken)) {
    throw new Error("DEVSPACE_TOKEN or DEVSPACE_TOKEN_FILE is required in pooled mode.");
  }
  const dedicatedMcpToken = scopedToken(readSecret(env, "DEVSPACE_MCP_TOKEN"));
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
  const skillsDir = resolveMaybeVirtual(
    workspacesDir,
    get(env, "DEVSPACE_SKILLS_DIR"),
    NodePath.join(VIRTUAL_WORKSPACES, ".devspace", "skills"),
  );
  const brainDir = resolveMaybeVirtual(
    workspacesDir,
    get(env, "DEVSPACE_BRAIN_DIR"),
    NodePath.join(VIRTUAL_WORKSPACES, ".devspace", "brain"),
  );
  return {
    mode,
    baseDir,
    workspacesDir,
    skillsDir,
    brainDir,
    apiUrl: apiUrlOf(env),
    mcpGatewayUrl: mcpGatewayOf(env),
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
