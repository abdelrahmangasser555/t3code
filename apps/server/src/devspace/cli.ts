import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { atomicWriteJson, readDevspaceConfig, type Env } from "./config.ts";
import { applyDevspaceRuntimeEnv } from "./processEnv.ts";
import { readStatus, releaseMetadata, statusIsLive } from "./release.ts";
import { desktopAppCommand, resolveLaunchWindow } from "./window.ts";
import { DEVSPACE_CODE_APP_ID, resolveDevspaceBrand } from "@t3tools/shared/devspaceBrand";

const cliAppName = () => resolveDevspaceBrand(process.env, true)!.name;

const HELP = [
  "Usage: t3 devspace <start|status|stop|manifest> [options]  (" + cliAppName() + ")",
  "",
  "  --subscription pooled|personal   Subscription mode",
  "  --workspaces <dir>               Shared workspaces folder",
  "  --base-dir <dir>                 " + cliAppName() + " data folder",
  "  --status-file <file>             Status and health file",
  "  --host <host>                    Web server host (default 127.0.0.1)",
  "  --port <port>                    Web server port (default 3773; also PORT / DEVSPACE_PORT)",
  "  --mcp-host <host>                MCP harness host",
  "  --mcp-port <port>                MCP harness port (default 3103)",
  "  --expect-version <version>       Refuse to start unless this version is installed",
  "  --output <file>                  Write the release manifest to a file",
  "  --timeout <seconds>              Stop timeout (default 15)",
  "",
  "G3 Code starts in its own native window (Tauri WebviewWindow, a browser window, or the",
  "t3code desktop app). It is not framed. After GET /health is ready, POST /devspace/bootstrap",
  "with a one-time code (body only; never a query string) to set the session cookie.",
  "",
  "Set DEVSPACE_CODE_APP_NAME to change the application name.",
  "Set DEVSPACE_LAUNCH_WINDOW=browser|desktop to open a host window (default: none, launcher owns it).",
  "",
  "RAM: spawn with --max-old-space-size=384 --max-semi-space-size=8 (do not pass --enable-source-maps).",
  "and a packed `t3` (or node apps/server/dist/bin.mjs). Vite/dev URLs are ignored.",
].join(String.fromCharCode(10));

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function print(value: unknown) {
  process.stdout.write(JSON.stringify(value, null, 2) + String.fromCharCode(10));
}

function port(value: string, name: string): string {
  if (!/^[0-9]+$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
    throw new Error(name + " must be a port from 1 to 65535.");
  }
  return value;
}

export function resolveDevspaceListenPort(
  values: { readonly port?: string },
  env: Env = process.env,
): string {
  return port(
    values.port ??
      (env.DEVSPACE_PORT?.trim() || env.PORT?.trim() || env.T3CODE_PORT?.trim() || "3773"),
    "--port",
  );
}

/** Returns true when the command is complete, false when argv now describes the server to run. */
export async function runDevspaceCli(): Promise<boolean> {
  const action = process.argv[3] ?? "start";
  if (action === "--help" || action === "-h" || action === "help") {
    process.stdout.write(HELP + String.fromCharCode(10));
    return true;
  }
  if (!["start", "status", "stop", "manifest"].includes(action)) {
    throw new Error("Unknown DevSpace command. Run t3 devspace --help.");
  }
  const { values } = NodeUtil.parseArgs({
    args: process.argv.slice(4),
    strict: true,
    allowPositionals: false,
    options: {
      subscription: { type: "string" },
      workspaces: { type: "string" },
      "base-dir": { type: "string" },
      "status-file": { type: "string" },
      host: { type: "string" },
      port: { type: "string" },
      "mcp-host": { type: "string" },
      "mcp-port": { type: "string" },
      "expect-version": { type: "string" },
      output: { type: "string" },
      timeout: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    process.stdout.write(HELP + String.fromCharCode(10));
    return true;
  }
  const release = releaseMetadata();
  if (action === "manifest") {
    if (values.output) atomicWriteJson(NodePath.resolve(values.output), release);
    print(release);
    return true;
  }

  process.env.T3CODE_DEVSPACE = "1";
  applyDevspaceRuntimeEnv();
  const mapping: Array<[string | undefined, string]> = [
    [values.subscription, "DEVSPACE_SUBSCRIPTION_MODE"],
    [values.workspaces && NodePath.resolve(values.workspaces), "DEVSPACE_WORKSPACES_DIR"],
    [values["base-dir"] && NodePath.resolve(values["base-dir"]), "T3CODE_HOME"],
    [values["status-file"] && NodePath.resolve(values["status-file"]), "DEVSPACE_STATUS_FILE"],
    [values["mcp-host"], "DEVSPACE_MCP_HOST"],
    [values["mcp-port"] && port(values["mcp-port"], "--mcp-port"), "DEVSPACE_MCP_PORT"],
  ];
  for (const [value, name] of mapping) {
    if (value !== undefined) process.env[name] = value;
  }
  const config = readDevspaceConfig();
  if (!config) throw new Error("DevSpace is not enabled.");
  const current = readStatus(config.statusFile);
  const live = statusIsLive(current);

  if (action === "status") {
    const updated =
      typeof current?.updatedAt === "string" ? Date.parse(current.updatedAt) : Number.NaN;
    const fresh = Number.isFinite(updated) && Date.now() - updated <= 10_000;
    if (!live) {
      print({
        ...current,
        appId: DEVSPACE_CODE_APP_ID,
        displayName: cliAppName(),
        ready: false,
        running: false,
        idle: false,
        inUse: false,
        pid: null,
        healthy: false,
      });
      process.exitCode = 3;
      return true;
    }
    const healthy = fresh && current?.ready === true;
    print({ ...current, healthy });
    if (!healthy) process.exitCode = 1;
    return true;
  }

  const markStopped = () => {
    const latest = readStatus(config.statusFile);
    if (latest && !statusIsLive(latest)) {
      atomicWriteJson(config.statusFile, {
        ...latest,
        ready: false,
        running: false,
        idle: false,
        inUse: false,
        activeThreads: 0,
        pid: null,
        processStartId: null,
        updatedAt: new Date().toISOString(),
        stoppedAt: new Date().toISOString(),
      });
    }
  };

  if (action === "stop") {
    const timeout = values.timeout === undefined ? 15 : Number(values.timeout);
    if (!Number.isFinite(timeout) || timeout <= 0) {
      throw new Error("--timeout must be a positive number of seconds.");
    }
    if (live && current && typeof current.pid === "number") {
      const pid = current.pid;
      try {
        process.kill(pid, "SIGTERM");
      } catch (error) {
        if (statusIsLive(current)) throw error;
      }
      const deadline = Date.now() + timeout * 1000;
      while (statusIsLive(current) && Date.now() < deadline) await sleep(100);
      if (statusIsLive(current)) {
        process.kill(pid, "SIGKILL");
        const killDeadline = Date.now() + 3_000;
        while (statusIsLive(current) && Date.now() < killDeadline) await sleep(100);
      }
      if (statusIsLive(current)) throw new Error(cliAppName() + " did not stop.");
    }
    markStopped();
    print({
      appId: DEVSPACE_CODE_APP_ID,
      displayName: cliAppName(),
      running: false,
      ready: false,
      pid: null,
    });
    return true;
  }

  if (
    values["expect-version"] !== undefined &&
    values["expect-version"].replace(/^v/, "") !== release.version
  ) {
    throw new Error(
      "Installed " +
        cliAppName() +
        " version is " +
        release.version +
        ", expected " +
        values["expect-version"] +
        ".",
    );
  }
  if (live) throw new Error(cliAppName() + " is already running for this DevSpace status file.");
  NodeFS.mkdirSync(config.workspacesDir, { recursive: true });
  NodeFS.mkdirSync(config.skillsDir, { recursive: true });
  NodeFS.mkdirSync(config.brainDir, { recursive: true });
  NodeFS.mkdirSync(config.baseDir, { recursive: true, mode: 0o700 });
  process.chdir(config.workspacesDir);
  const host = values.host ?? (process.env.DEVSPACE_HOST?.trim() || "127.0.0.1");
  const serverPort = resolveDevspaceListenPort(values);
  process.env.T3CODE_HOME = config.baseDir;
  // Never auto-open a pairing URL (that would put a token in a query string). The launcher
  // opens a native WebviewWindow / browser / desktop window and POSTs /devspace/bootstrap.
  process.env.T3CODE_NO_BROWSER = process.env.T3CODE_NO_BROWSER || "1";
  if (resolveLaunchWindow() === "desktop" && !process.env.T3CODE_DESKTOP_BIN?.trim()) {
    const desktop = desktopAppCommand();
    if (desktop) {
      process.env.T3CODE_DESKTOP_BIN = desktop.command;
    }
  }
  process.argv = [
    ...process.argv.slice(0, 2),
    "serve",
    "--host",
    host,
    "--port",
    serverPort,
    "--base-dir",
    config.baseDir,
  ];
  return false;
}
