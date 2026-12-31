import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { Env } from "./config.ts";

export type LaunchWindow = "none" | "browser" | "desktop";

export type NativeWindowTarget = {
  readonly kind: "webview" | "browser" | "desktop";
  readonly origin: string;
  readonly url: string;
  readonly framed: false;
};

/** G3 Code opens in a top-level native window. It is never framed by Dev Box. */
export function resolveLaunchWindow(env: Env = process.env): LaunchWindow {
  const value = (env.DEVSPACE_LAUNCH_WINDOW ?? "").trim().toLowerCase();
  if (value === "browser" || value === "desktop" || value === "none") return value;
  return "none";
}

export function nativeWindowTarget(
  origin: string,
  env: Env = process.env,
): NativeWindowTarget {
  const launch = resolveLaunchWindow(env);
  const url = origin.replace(/\/+$/, "") + "/";
  const kind = launch === "desktop" ? "desktop" : launch === "browser" ? "browser" : "webview";
  return { kind, origin: origin.replace(/\/+$/, ""), url, framed: false };
}

export function desktopAppCommand(
  env: Env = process.env,
): { readonly command: string; readonly args: readonly string[]; readonly cwd?: string } | undefined {
  const bin = env.T3CODE_DESKTOP_BIN?.trim();
  if (bin) return { command: bin, args: [] };
  const start = NodePath.resolve(
    import.meta.dirname,
    "../../../desktop/scripts/start-electron.mjs",
  );
  if (NodeFS.existsSync(start)) {
    return {
      command: process.execPath,
      args: [start],
      cwd: NodePath.dirname(NodePath.dirname(start)),
    };
  }
  return undefined;
}

export function nativeWindowHint(origin: string, env: Env = process.env): string {
  const target = nativeWindowTarget(origin, env);
  return (
    "G3 Code launches in a native window (not an iframe). Open " +
    target.url +
    " after POST /devspace/bootstrap; do not put a token in the URL."
  );
}
