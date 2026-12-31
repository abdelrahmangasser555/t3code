import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

import { httpUrl, type Env, isRecord } from "./config.ts";
import { isHandoffTicket } from "./redact.ts";

export type HandoffIdentity = {
  readonly userId: string;
  readonly appId: string;
  readonly sessionId: string;
  readonly origin: string;
  readonly env: Readonly<Record<string, string>>;
};

export type HandoffFailure = {
  readonly ok: false;
  readonly code: "handoff_expired" | "handoff_consumed";
  readonly status: 401;
};

export type HandoffSuccess = {
  readonly ok: true;
  readonly identity: HandoffIdentity;
};

export type LocalHandoffSession = {
  readonly token: string;
  readonly identity: HandoffIdentity;
  readonly ticketHash: string;
};

const CONSUME_PATH = "/internal/launcher/handoff/consume";

let remembered: LocalHandoffSession | undefined;

export function resetHandoffState(): void {
  remembered = undefined;
}

export function rememberedHandoff(): LocalHandoffSession | undefined {
  return remembered;
}

export function rememberHandoff(session: LocalHandoffSession): void {
  remembered = session;
}

export function hashTicket(ticket: string): string {
  return NodeCrypto.createHash("sha256").update(ticket).digest("hex");
}

export function ticketFromAuthorization(header: string | undefined): string | undefined {
  if (!header) return undefined;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  const ticket = match?.[1];
  return ticket && isHandoffTicket(ticket) ? ticket : undefined;
}

export function urlCarriesToken(searchParams: URLSearchParams): boolean {
  return searchParams.has("token") || searchParams.has("ticket") || searchParams.has("code");
}

function readTokenFile(path: string, requireMode0600: boolean): string {
  let stat: NodeFS.Stats;
  try {
    stat = NodeFS.statSync(path);
  } catch {
    throw new Error("DEVSPACE_TOKEN_FILE could not be read.");
  }
  if (requireMode0600 && (stat.mode & 0o077) !== 0) {
    throw new Error("DEVSPACE_TOKEN_FILE must be mode 0600.");
  }
  let value: string;
  try {
    value = NodeFS.readFileSync(path, "utf8").trim();
  } catch {
    throw new Error("DEVSPACE_TOKEN_FILE could not be read.");
  }
  if (!value) throw new Error("DEVSPACE_TOKEN_FILE is empty.");
  if (/[\r\n]/.test(value)) throw new Error("DEVSPACE_TOKEN_FILE must contain a single token.");
  return value;
}

export function readHandoffTicket(env: Env = process.env): string {
  const file = env.DEVSPACE_TOKEN_FILE?.trim();
  if (file) {
    const fromFile = readTokenFile(file, true);
    if (isHandoffTicket(fromFile)) return fromFile;
  }
  const direct = env.DEVSPACE_TOKEN?.trim();
  return direct && isHandoffTicket(direct) ? direct : "";
}

export function handoffApiUrl(env: Env = process.env): string {
  const value =
    env.DEVSPACE_API_URL?.trim() || env.DEVSPACE_BETTER_AUTH_URL?.trim() || "http://127.0.0.1:3001";
  return httpUrl(value, "DEVSPACE_API_URL");
}

export function clearHandoffEnv(env: NodeJS.ProcessEnv = process.env): void {
  if (env.DEVSPACE_TOKEN && isHandoffTicket(env.DEVSPACE_TOKEN.trim())) {
    delete env.DEVSPACE_TOKEN;
  }
}

type FetchLike = (
  input: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ status: number; json: () => Promise<unknown> }>;

function asIdentity(value: unknown): HandoffIdentity | undefined {
  if (!isRecord(value)) return undefined;
  if (
    typeof value.userId !== "string" ||
    typeof value.appId !== "string" ||
    typeof value.sessionId !== "string" ||
    typeof value.origin !== "string"
  ) {
    return undefined;
  }
  const env: Record<string, string> = {};
  if (isRecord(value.env)) {
    for (const [key, entry] of Object.entries(value.env)) {
      if (typeof entry === "string") env[key] = entry;
    }
  }
  return {
    userId: value.userId,
    appId: value.appId,
    sessionId: value.sessionId,
    origin: value.origin,
    env,
  };
}

export async function consumeHandoffTicket(
  ticket: string,
  options: { readonly apiUrl: string; readonly fetch?: FetchLike } = {
    apiUrl: handoffApiUrl(),
  },
): Promise<HandoffSuccess | HandoffFailure> {
  if (!isHandoffTicket(ticket)) {
    return { ok: false, code: "handoff_expired", status: 401 };
  }
  const ticketHash = hashTicket(ticket);
  if (remembered?.ticketHash === ticketHash) {
    return { ok: true, identity: remembered.identity };
  }
  const fetchImpl = options.fetch ?? fetch;
  let response: { status: number; json: () => Promise<unknown> };
  try {
    response = await fetchImpl(`${options.apiUrl}${CONSUME_PATH}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${ticket}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({}),
    });
  } catch {
    return { ok: false, code: "handoff_expired", status: 401 };
  }
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }
  if (response.status === 401) {
    const code =
      isRecord(payload) && payload.code === "handoff_consumed"
        ? "handoff_consumed"
        : "handoff_expired";
    return { ok: false, code, status: 401 };
  }
  const identity = asIdentity(payload);
  if (response.status !== 200 || !identity) {
    return { ok: false, code: "handoff_expired", status: 401 };
  }
  return { ok: true, identity };
}
