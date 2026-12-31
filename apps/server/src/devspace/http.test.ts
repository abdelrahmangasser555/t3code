import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it as effectIt } from "@effect/vitest";
import { afterEach, beforeEach, describe, it, vi } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";

import * as ServerConfig from "../config.ts";
import { mintBootstrapCode, resetBootstrapState } from "./bootstrap.ts";
import { spaFrameHeaders } from "./csp.ts";
import { canServeUi, healthBody } from "./health.ts";
import { layerDevspaceHttp } from "./http.ts";
import { acceptOpen, resetLastOpen } from "./open.ts";
import { PathConfineError } from "./paths.ts";
import { resetHandoffState } from "./handoff.ts";

let temp: string;
let workspaces: string;

beforeEach(() => {
  temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "devspace-http-"));
  workspaces = NodePath.join(temp, "workspaces");
  NodeFS.mkdirSync(NodePath.join(workspaces, "project"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(workspaces, "project", "readme.md"), "hi\n");
  resetLastOpen();
  resetBootstrapState();
  resetHandoffState();
  for (const key of Object.keys(process.env)) {
    if (
      key.startsWith("DEVSPACE_") ||
      key === "T3CODE_DEVSPACE" ||
      key === "G3CODE_DEVSPACE" ||
      key === "T3CODE_HOME" ||
      key === "WORKSPACE_ROOT" ||
      key === "MCP_GATEWAY_URL" ||
      key === "DEVELOPER_ORIGIN" ||
      key === "ADMIN_ORIGIN"
    ) {
      vi.stubEnv(key, undefined);
    }
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  NodeFS.rmSync(temp, { recursive: true, force: true });
});

describe("DevSpace health and CSP", () => {
  it("is ready only when the server can serve the UI", () => {
    expect(canServeUi({})).toBe(false);
    expect(canServeUi({ staticDir: "/tmp/ui" })).toBe(true);
    expect(canServeUi({ devUrl: { origin: "http://127.0.0.1:5173" } })).toBe(true);
    expect(healthBody(1)).toEqual({ ok: true, ready: true, appId: "g3-code", readyAt: 1 });
  });

  it("denies framing by default so G3 Code opens in a native window", () => {
    expect(spaFrameHeaders({})["Content-Security-Policy"]).toBe("frame-ancestors 'none'");
    expect(spaFrameHeaders({})["X-Frame-Options"]).toBe("DENY");
    const native = spaFrameHeaders({ T3CODE_DEVSPACE: "1" });
    expect(native["Content-Security-Policy"]).toBe("frame-ancestors 'none'");
    expect(native["X-Frame-Options"]).toBe("DENY");
    const headers = spaFrameHeaders({
      T3CODE_DEVSPACE: "1",
      DEVELOPER_ORIGIN: "https://dev.example.test",
      ADMIN_ORIGIN: "https://admin.example.test",
    });
    const csp = headers["Content-Security-Policy"] ?? "";
    expect(csp.startsWith("frame-ancestors 'self'")).toBe(true);
    expect(csp).toContain("https://dev.example.test");
    expect(csp).toContain("https://admin.example.test");
    expect(csp).not.toContain("*");
    expect(csp).not.toContain("1421");
    expect(headers["X-Frame-Options"]).toBeUndefined();
  });
});

describe("DevSpace deep links", () => {
  it("confines folder, file, and project paths to /workspaces", () => {
    const config = { workspacesDir: workspaces };
    expect(acceptOpen(config, { kind: "folder", path: "/workspaces/project" })).toMatchObject({
      kind: "folder",
      absolute: NodePath.join(workspaces, "project"),
    });
    expect(acceptOpen(config, { kind: "file", path: "project/readme.md" }).kind).toBe("file");
    expect(acceptOpen(config, { kind: "project", path: "project" }).kind).toBe("project");
    expect(() => acceptOpen(config, { kind: "folder", path: "/workspaces/../etc" })).toThrow(
      PathConfineError,
    );
    expect(() => acceptOpen(config, { kind: "folder", path: "/etc/passwd" })).toThrow(
      PathConfineError,
    );
    expect(() => acceptOpen(config, { kind: "file", path: "project" })).toThrow(PathConfineError);
  });
});

describe("DevSpace launcher HTTP", () => {
  effectIt.effect(
    "serves /health and /open with CSP, rejects query tokens, and confines paths",
    () =>
      Effect.gen(function* () {
        vi.stubEnv("T3CODE_DEVSPACE", "1");
        vi.stubEnv("DEVSPACE_SUBSCRIPTION_MODE", "personal");
        vi.stubEnv("DEVSPACE_WORKSPACES_DIR", workspaces);
        const staticDir = NodePath.join(temp, "ui");
        NodeFS.mkdirSync(staticDir);
        NodeFS.writeFileSync(NodePath.join(staticDir, "index.html"), "<html></html>");
        const config = yield* ServerConfig.ServerConfig;
        const { handler, dispose } = HttpRouter.toWebHandler(
          layerDevspaceHttp.pipe(
            Layer.provideMerge(ServerConfig.layer({ ...config, staticDir })),
            Layer.provideMerge(HttpServer.layerServices),
            Layer.provideMerge(NodeServices.layer),
          ),
          { disableLogger: true },
        );
        yield* Effect.addFinalizer(() => Effect.promise(dispose));

        const health = yield* Effect.promise(() =>
          handler(new Request("http://127.0.0.1:3773/health")),
        );
        expect(health.status).toBe(200);
        expect(yield* Effect.promise(() => health.json())).toMatchObject({
          ok: true,
          ready: true,
          appId: "g3-code",
        });
        expect(health.headers.get("content-security-policy") ?? "").toBe("frame-ancestors 'none'");
        expect(health.headers.get("x-frame-options")).toBe("DENY");

        const query = yield* Effect.promise(() =>
          handler(new Request("http://127.0.0.1:3773/health?token=dsh_leak")),
        );
        expect(query.status).toBe(400);
        expect(yield* Effect.promise(() => query.text())).not.toContain("dsh_");

        const opened = yield* Effect.promise(() =>
          handler(
            new Request("http://127.0.0.1:3773/open", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ kind: "folder", path: "/workspaces/project" }),
            }),
          ),
        );
        expect(opened.status).toBe(200);
        expect(yield* Effect.promise(() => opened.json())).toEqual({ accepted: true });

        const denied = yield* Effect.promise(() =>
          handler(
            new Request("http://127.0.0.1:3773/open", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ kind: "folder", path: "/workspaces/../etc/passwd" }),
            }),
          ),
        );
        expect(denied.status).toBe(400);
        expect(yield* Effect.promise(() => denied.json())).toMatchObject({ code: "invalid_path" });

        const code = mintBootstrapCode({
          origins: ["http://127.0.0.1:3773"],
          token: "sess_bootstrap",
          sessionExpiresAt: Date.now() + 60_000,
        });
        const boot = yield* Effect.promise(() =>
          handler(
            new Request("http://127.0.0.1:3773/devspace/bootstrap", {
              method: "POST",
              headers: {
                "content-type": "application/json",
                origin: "http://127.0.0.1:3773",
              },
              body: JSON.stringify({ code }),
              redirect: "manual",
            }),
          ),
        );
        expect(boot.status).toBe(302);
        expect(boot.headers.get("location")).toBe("/");
        expect(boot.headers.get("location") ?? "").not.toContain(code);
        expect(boot.headers.get("set-cookie") ?? "").toContain("HttpOnly");
        expect(boot.headers.get("set-cookie") ?? "").toMatch(/samesite=strict/i);
        expect(boot.headers.get("set-cookie") ?? "").toContain("sess_bootstrap");

        const reused = yield* Effect.promise(() =>
          handler(
            new Request("http://127.0.0.1:3773/devspace/bootstrap", {
              method: "POST",
              headers: { "content-type": "application/json", origin: "http://127.0.0.1:3773" },
              body: JSON.stringify({ code }),
              redirect: "manual",
            }),
          ),
        );
        expect(reused.status).toBe(401);
        expect(yield* Effect.promise(() => reused.json())).toMatchObject({
          code: "bootstrap_consumed",
        });

        const leaked = yield* Effect.promise(() =>
          handler(new Request("http://127.0.0.1:3773/devspace/bootstrap?code=" + code)),
        );
        expect(leaked.status).toBe(400);
        expect(yield* Effect.promise(() => leaked.text())).not.toContain(code);

        const get = yield* Effect.promise(() =>
          handler(new Request("http://127.0.0.1:3773/devspace/bootstrap")),
        );
        expect(get.status).toBe(405);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          ServerConfig.layerTest(temp, { prefix: "devspace-launcher-" }).pipe(
            Layer.provideMerge(NodeServices.layer),
          ),
        ),
      ),
  );
});
