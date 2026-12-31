import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  consumeHandoffTicket,
  hashTicket,
  readHandoffTicket,
  resetHandoffState,
  ticketFromAuthorization,
  urlCarriesToken,
} from "./handoff.ts";
import { redactSecrets } from "./redact.ts";

const TICKET = "dsh_once_only_ticket";
const IDENTITY = {
  userId: "usr_1",
  appId: "g3-code",
  sessionId: "lns_1",
  origin: "http://127.0.0.1:3773",
  env: { DEVSPACE_WORKSPACE_ROOT: "/workspaces" },
};

let temp: string;

beforeEach(() => {
  resetHandoffState();
  temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "devspace-handoff-"));
});

afterEach(() => {
  NodeFS.rmSync(temp, { recursive: true, force: true });
});

describe("DevSpace handoff", () => {
  it("consumes a valid ticket from the Authorization header only", async () => {
    const calls: Array<{ url: string; init: { headers: Record<string, string>; body: string } }> =
      [];
    const result = await consumeHandoffTicket(TICKET, {
      apiUrl: "http://127.0.0.1:3001",
      fetch: async (url, init) => {
        calls.push({ url, init });
        return { status: 200, json: async () => IDENTITY };
      },
    });
    expect(result).toEqual({ ok: true, identity: IDENTITY });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("http://127.0.0.1:3001/internal/launcher/handoff/consume");
    expect(calls[0]?.url).not.toContain(TICKET);
    expect(calls[0]?.init.headers.authorization).toBe(`Bearer ${TICKET}`);
    expect(calls[0]?.init.body).toBe("{}");
    expect(JSON.stringify(calls)).not.toContain("token=");
  });

  it("treats an expired ticket as handoff_expired", async () => {
    const result = await consumeHandoffTicket(TICKET, {
      apiUrl: "http://127.0.0.1:3001",
      fetch: async () => ({ status: 401, json: async () => ({ code: "handoff_expired" }) }),
    });
    expect(result).toEqual({ ok: false, code: "handoff_expired", status: 401 });
  });

  it("treats a consumed ticket as handoff_consumed", async () => {
    const result = await consumeHandoffTicket(TICKET, {
      apiUrl: "http://127.0.0.1:3001",
      fetch: async () => ({ status: 401, json: async () => ({ code: "handoff_consumed" }) }),
    });
    expect(result).toEqual({ ok: false, code: "handoff_consumed", status: 401 });
  });

  it("reads a dsh_ ticket from a 0600 file and ignores query strings", () => {
    const file = NodePath.join(temp, "token");
    NodeFS.writeFileSync(file, TICKET, { mode: 0o600 });
    expect(readHandoffTicket({ DEVSPACE_TOKEN_FILE: file })).toBe(TICKET);
    expect(ticketFromAuthorization(`Bearer ${TICKET}`)).toBe(TICKET);
    expect(ticketFromAuthorization("Bearer dsp_not_a_ticket")).toBeUndefined();
    expect(urlCarriesToken(new URLSearchParams("token=" + TICKET))).toBe(true);
    expect(urlCarriesToken(new URLSearchParams("ticket=" + TICKET))).toBe(true);
    expect(urlCarriesToken(new URLSearchParams("code=bootstrap"))).toBe(true);
    expect(urlCarriesToken(new URLSearchParams("path=/workspaces/app"))).toBe(false);
  });

  it("never leaves tickets in log text", () => {
    const extra = [TICKET, "dsp_user_scoped_token"];
    const line = redactSecrets(
      `handoff Authorization=Bearer ${TICKET} hash=${hashTicket(TICKET)} also dsp_user_scoped_token`,
      extra,
    );
    expect(line).not.toContain("dsh_");
    expect(line).not.toContain("dsp_");
    expect(line).not.toContain(TICKET);
    expect(line).toContain("[redacted]");
    expect(line).toContain(`hash=${hashTicket(TICKET)}`);
  });
});
