import * as NodeVM from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  brandText,
  DEVSPACE_CODE_APP_NAME,
  getDevspaceBrand,
  makeDevspaceBrand,
  renderDevspaceHtml,
  resolveDevspaceBrand,
} from "@t3tools/shared/devspaceBrand";

import { transformDevspaceBrand } from "../../../../scripts/lib/devspace-brand-plugin.ts";
import { renderDevspaceAsset } from "./brand.ts";
import { releaseMetadata } from "./release.ts";

beforeEach(() => {
  for (const key of ["T3CODE_DEVSPACE", "G3CODE_DEVSPACE", "DEVSPACE_CODE_APP_NAME"]) {
    vi.stubEnv(key, undefined);
  }
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const html =
  '<html><head><title>T3 Code (Beta)</title><link rel="icon" href="/favicon.ico"></head>' +
  '<body><img id="boot-shell-logo" src="/apple-touch-icon.png" alt="T3 Code"></body></html>';

describe("DevSpace brand", () => {
  it("keeps upstream branding when DevSpace mode is off", () => {
    vi.stubEnv("DEVSPACE_CODE_APP_NAME", "Custom Code");
    expect(getDevspaceBrand()).toBeNull();
    expect(brandText("Welcome to T3 Code")).toBe("Welcome to T3 Code");
    expect(resolveDevspaceBrand({ DEVSPACE_CODE_APP_NAME: "Custom Code" })).toBeNull();
  });

  it.each(["T3CODE_DEVSPACE", "G3CODE_DEVSPACE"])("defaults to G3 Code with %s", (flag) => {
    vi.stubEnv(flag, "1");
    expect(DEVSPACE_CODE_APP_NAME).toBe("G3 Code");
    expect(getDevspaceBrand()).toEqual({ name: "G3 Code", slug: "g3-code" });
    expect(brandText("Welcome to T3 Code")).toBe("Welcome to G3 Code");
    expect(releaseMetadata()).toMatchObject({
      appId: "g3-code",
      displayName: "G3 Code",
      brandSlug: "g3-code",
    });
    const page = new TextDecoder().decode(
      renderDevspaceAsset("index.html", new TextEncoder().encode(html), true).bytes,
    );
    expect(page).toContain("<title>G3 Code — DevSpace</title>");
    expect(page).toContain('<meta name="devspace-code-app" content="G3 Code">');
    expect(page).not.toContain("T3 Code");
  });

  it("overrides server, web, and release branding with DEVSPACE_CODE_APP_NAME", () => {
    vi.stubEnv("T3CODE_DEVSPACE", "1");
    vi.stubEnv("DEVSPACE_CODE_APP_NAME", "Custom Code");
    expect(getDevspaceBrand()).toEqual({ name: "Custom Code", slug: "custom-code" });
    expect(brandText("T3 Code settings")).toBe("Custom Code settings");
    expect(brandText("T3-Code-Startseite")).toBe("Custom Code-Startseite");
    expect(brandText("T3 Connect")).toBe("Custom Code Connect");
    expect(brandText("T3 Chat")).toBe("T3 Chat");
    expect(brandText("Run t3 devspace with T3CODE_HOME")).toBe("Run t3 devspace with T3CODE_HOME");
    expect(brandText("T3 Code · ")).toBe("T3 Code · ");
    expect(releaseMetadata()).toMatchObject({
      appId: "g3-code",
      displayName: "Custom Code",
      brandSlug: "custom-code",
    });

    const page = renderDevspaceHtml(html, getDevspaceBrand()!);
    expect(page).toContain("<title>Custom Code — DevSpace</title>");
    expect(page).not.toContain("T3 Code");

    const manifest = renderDevspaceAsset(
      "manifest.webmanifest",
      new TextEncoder().encode(JSON.stringify({ name: "T3 Code", short_name: "T3 Code" })),
      false,
    );
    expect(JSON.parse(new TextDecoder().decode(manifest.bytes))).toMatchObject({
      name: "Custom Code",
      short_name: "Custom Code",
    });

    const source = [
      'const title = { $_hash: "abc", $_tree: "Open T3 Code" };',
      'const message = "T3 Code " + "is ready";',
      "globalThis.result = [title, message];",
    ].join("\n");
    const transformed = transformDevspaceBrand(source, "/repo/apps/web/src/example.ts");
    expect(transformed).not.toBeNull();
    const context: { result?: unknown; __devspaceBrandText: typeof brandText } = {
      __devspaceBrandText: brandText,
    };
    NodeVM.runInNewContext(
      transformed!.code.replace(/^import .*$/m, ""),
      Object.assign(context, { globalThis: context }),
    );
    expect(context.result).toEqual([
      { $_hash: "abc", $_tree: "Open Custom Code" },
      "Custom Code is ready",
    ]);
  });

  it("reads the server-provided brand in the browser", async () => {
    vi.resetModules();
    vi.stubGlobal("window", {});
    vi.stubGlobal("document", {
      querySelector: (selector: string) =>
        selector === 'meta[name="devspace-code-app"]'
          ? { getAttribute: () => "Custom Code" }
          : null,
    });
    const browser = await import("@t3tools/shared/devspaceBrand");
    expect(browser.getDevspaceBrand()).toEqual({ name: "Custom Code", slug: "custom-code" });
    expect(browser.brandText("T3 Code home")).toBe("Custom Code home");
  });

  it("escapes custom names in HTML and falls back for blank overrides", () => {
    const page = renderDevspaceHtml(html, makeDevspaceBrand('A < B & "C"'));
    expect(page).toContain("<title>A &lt; B &amp; &quot;C&quot; — DevSpace</title>");
    expect(resolveDevspaceBrand({ T3CODE_DEVSPACE: "1", DEVSPACE_CODE_APP_NAME: "  " })).toEqual({
      name: "G3 Code",
      slug: "g3-code",
    });
  });
});
