import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  BOOTSTRAP_TTL_MS,
  bootstrapCodeFilePath,
  consumeBootstrapCode,
  mintBootstrapCode,
  originAllowed,
  readBootstrapCodeFile,
  resetBootstrapState,
  safeBootstrapNext,
  writeBootstrapCodeFile,
} from "./bootstrap.ts";

let temp: string;

beforeEach(() => {
  resetBootstrapState();
  temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "devspace-bootstrap-"));
});

afterEach(() => {
  resetBootstrapState();
  NodeFS.rmSync(temp, { recursive: true, force: true });
});

describe("DevSpace bootstrap codes", () => {
  it("mints a single-use origin-bound code that expires within 60s", () => {
    const now = 1_000_000;
    const code = mintBootstrapCode({
      origins: ["http://127.0.0.1:3773", "http://127.0.0.1:3773/"],
      token: "sess_token",
      sessionExpiresAt: now + 86_400_000,
      now,
      ttlMs: 90_000,
    });
    expect(code).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(code).not.toContain("token");
    expect(consumeBootstrapCode(code, { origin: "http://127.0.0.1:3773", now: now + 1 })).toEqual({
      ok: true,
      token: "sess_token",
      sessionExpiresAt: now + 86_400_000,
    });
    expect(consumeBootstrapCode(code, { origin: "http://127.0.0.1:3773", now: now + 2 })).toEqual({
      ok: false,
      code: "bootstrap_consumed",
    });
  });

  it("rejects a code after 60 seconds and from another origin", () => {
    const now = 5_000;
    const code = mintBootstrapCode({
      origins: ["http://127.0.0.1:3773"],
      token: "sess_token",
      sessionExpiresAt: now + 86_400_000,
      now,
      ttlMs: BOOTSTRAP_TTL_MS,
    });
    expect(
      consumeBootstrapCode(code, {
        origin: "https://evil.example",
        now: now + 1,
      }),
    ).toEqual({ ok: false, code: "bootstrap_origin" });
    const later = mintBootstrapCode({
      origins: ["http://127.0.0.1:3773"],
      token: "sess_token",
      sessionExpiresAt: now + 86_400_000,
      now,
    });
    expect(
      consumeBootstrapCode(later, {
        origin: "http://127.0.0.1:3773",
        now: now + BOOTSTRAP_TTL_MS + 1,
      }),
    ).toEqual({ ok: false, code: "bootstrap_expired" });
  });

  it("allows a missing Origin (top-level form POST) and writes a 0600 code file", () => {
    const now = 1_000_000;
    const code = mintBootstrapCode({
      origins: ["http://127.0.0.1:3773"],
      token: "sess_token",
      sessionExpiresAt: now + 60_000,
      now,
    });
    expect(originAllowed(undefined, ["http://127.0.0.1:3773"])).toBe(true);
    expect(consumeBootstrapCode(code, { now })).toMatchObject({ ok: true, token: "sess_token" });
    const file = bootstrapCodeFilePath({ baseDir: temp });
    writeBootstrapCodeFile(file, "dsc_file_code");
    expect(readBootstrapCodeFile(file)).toBe("dsc_file_code");
    expect(NodeFS.statSync(file).mode & 0o077).toBe(0);
  });

  it("never puts a token in a redirect target", () => {
    expect(safeBootstrapNext("/workspaces/app")).toBe("/workspaces/app");
    expect(safeBootstrapNext("https://evil.test/")).toBe("/");
    expect(safeBootstrapNext("//evil.test")).toBe("/");
    expect(safeBootstrapNext("/open?token=dsh_leak")).toBe("/");
    expect(safeBootstrapNext("/open?code=secret")).toBe("/");
    expect(safeBootstrapNext({ next: "/x" })).toBe("/");
  });
});
