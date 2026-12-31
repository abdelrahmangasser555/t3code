import { describe, expect, it } from "vite-plus/test";

import { resolveDevspaceListenPort } from "./cli.ts";
import { desktopAppCommand, nativeWindowTarget, resolveLaunchWindow } from "./window.ts";

describe("DevSpace native window launch", () => {
  it("does not frame G3 Code and keeps tokens out of the window URL", () => {
    expect(resolveLaunchWindow({})).toBe("none");
    expect(resolveLaunchWindow({ DEVSPACE_LAUNCH_WINDOW: "browser" })).toBe("browser");
    expect(resolveLaunchWindow({ DEVSPACE_LAUNCH_WINDOW: "desktop" })).toBe("desktop");
    const target = nativeWindowTarget("http://127.0.0.1:3773", {});
    expect(target.framed).toBe(false);
    expect(target.kind).toBe("webview");
    expect(target.url).toBe("http://127.0.0.1:3773/");
    expect(target.url).not.toMatch(/token|ticket|code=/);
    expect(nativeWindowTarget("http://127.0.0.1:3773", { DEVSPACE_LAUNCH_WINDOW: "browser" }).kind).toBe(
      "browser",
    );
  });

  it("honours PORT for the documented spawn command and finds the desktop app when present", () => {
    expect(resolveDevspaceListenPort({}, { PORT: "4123" })).toBe("4123");
    expect(resolveDevspaceListenPort({ port: "3888" }, { PORT: "4123" })).toBe("3888");
    expect(resolveDevspaceListenPort({}, {})).toBe("3773");
    const desktop = desktopAppCommand({ T3CODE_DESKTOP_BIN: "/opt/t3/T3 Code" });
    expect(desktop).toEqual({ command: "/opt/t3/T3 Code", args: [] });
    expect(desktopAppCommand({})).toMatchObject({ command: process.execPath });
  });
});
