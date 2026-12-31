import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { Env } from "./config.ts";
import { isHandoffTicket } from "./redact.ts";

export const BOOTSTRAP_TTL_MS = 60_000;
export const BOOTSTRAP_COOKIE_SAMESITE = "strict" as const;

type BootstrapRecord = {
  readonly origins: readonly string[];
  readonly token: string;
  readonly sessionExpiresAt: number;
  readonly expiresAt: number;
  consumed: boolean;
};

const codes = new Map<string, BootstrapRecord>();

export function resetBootstrapState(): void {
  codes.clear();
}

export function hashBootstrapCode(code: string): string {
  return NodeCrypto.createHash("sha256").update(code).digest("hex");
}

function normalizeOrigin(value: string): string {
  return value.trim().replace(/\/+$/, "");
}

export function originAllowed(
  requestOrigin: string | undefined,
  bound: readonly string[],
): boolean {
  if (!requestOrigin) return true;
  const origin = normalizeOrigin(requestOrigin);
  return bound.some((entry) => normalizeOrigin(entry) === origin);
}

export function bootstrapCodeFilePath(
  config: { readonly baseDir: string },
  env: Env = process.env,
): string {
  const explicit = env.DEVSPACE_BOOTSTRAP_FILE?.trim();
  return explicit || NodePath.join(config.baseDir, "devspace", "bootstrap-code");
}

export function writeBootstrapCodeFile(path: string, code: string): void {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.tmp`;
  NodeFS.writeFileSync(temporary, `${code}\n`, { mode: 0o600, flag: "wx" });
  NodeFS.renameSync(temporary, path);
  NodeFS.chmodSync(path, 0o600);
}

export function readBootstrapCodeFile(path: string): string {
  let stat: NodeFS.Stats;
  try {
    stat = NodeFS.statSync(path);
  } catch {
    return "";
  }
  if ((stat.mode & 0o077) !== 0) return "";
  try {
    return NodeFS.readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}

export function mintBootstrapCode(input: {
  readonly origins: readonly string[];
  readonly token: string;
  readonly sessionExpiresAt: number;
  readonly now?: number;
  readonly ttlMs?: number;
}): string {
  const now = input.now ?? Date.now();
  const ttl = Math.min(Math.max(1, input.ttlMs ?? BOOTSTRAP_TTL_MS), BOOTSTRAP_TTL_MS);
  const origins = [
    ...new Set(input.origins.map(normalizeOrigin).filter((origin) => origin.length > 0)),
  ];
  const code = NodeCrypto.randomBytes(32).toString("base64url");
  codes.set(hashBootstrapCode(code), {
    origins,
    token: input.token,
    sessionExpiresAt: input.sessionExpiresAt,
    expiresAt: now + ttl,
    consumed: false,
  });
  return code;
}

export type BootstrapConsumeFailure = {
  readonly ok: false;
  readonly code:
    | "bootstrap_expired"
    | "bootstrap_consumed"
    | "bootstrap_origin"
    | "bootstrap_invalid";
};

export type BootstrapConsumeSuccess = {
  readonly ok: true;
  readonly token: string;
  readonly sessionExpiresAt: number;
};

export function consumeBootstrapCode(
  code: string,
  input: { readonly origin?: string; readonly now?: number } = {},
): BootstrapConsumeSuccess | BootstrapConsumeFailure {
  const trimmed = code.trim();
  if (!trimmed || isHandoffTicket(trimmed)) {
    return { ok: false, code: "bootstrap_invalid" };
  }
  const record = codes.get(hashBootstrapCode(trimmed));
  if (!record) return { ok: false, code: "bootstrap_invalid" };
  const now = input.now ?? Date.now();
  if (record.consumed) return { ok: false, code: "bootstrap_consumed" };
  if (now > record.expiresAt) return { ok: false, code: "bootstrap_expired" };
  if (!originAllowed(input.origin, record.origins)) {
    return { ok: false, code: "bootstrap_origin" };
  }
  record.consumed = true;
  return {
    ok: true,
    token: record.token,
    sessionExpiresAt: record.sessionExpiresAt,
  };
}

export function safeBootstrapNext(value: unknown): string {
  if (typeof value !== "string") return "/";
  const next = value.trim();
  if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return "/";
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(next)) return "/";
  const query = next.indexOf("?");
  if (query !== -1) {
    const params = new URLSearchParams(next.slice(query + 1));
    if (params.has("token") || params.has("ticket") || params.has("code")) return "/";
  }
  return next;
}
