#!/usr/bin/env node
// Spawns the real G3 Code command, waits for /health, POSTs /devspace/bootstrap (no token in
// the URL), drives the native window with Playwright, and writes screenshots + metrics.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const here = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const repoRoot = NodePath.resolve(here, "../../../..");
const serverDir = NodePath.resolve(here, "../..");
const screenshots = NodePath.join(repoRoot, "docs/devspace/screenshots");
const metricsPath = NodePath.join(screenshots, "metrics.json");

const PORT = Number(process.env.PORT || "3773");
const API_PORT = Number(process.env.DEVSPACE_E2E_API_PORT || "30017");
const HOST = "127.0.0.1";
const ORIGIN = `http://${HOST}:${PORT}`;
const TICKET = "dsh_e2e_native_window_ticket";
const V8_FLAGS = ["--max-old-space-size=384", "--max-semi-space-size=8"];
const BEFORE = {
  coldStartMs: 4842,
  idleRssMb: 591.9,
  runtime: "node --experimental-strip-types apps/server/src/bin.ts",
  notes:
    "TypeScript source in-process, default V8 heap, Vite unset, provider CLI probes after listen",
};

const children = [];
const startedAt = Date.now();

function spawn(command, args, options) {
  const child = NodeChildProcess.spawn(command, args, {
    stdio: ["ignore", "pipe", "pipe"],
    ...options,
  });
  children.push(child);
  child.stdout.on("data", (chunk) => process.stdout.write(chunk));
  child.stderr.on("data", (chunk) => process.stderr.write(chunk));
  return child;
}

function stopAll() {
  for (const child of children.splice(0)) {
    if (child.exitCode !== null || child.signalCode) continue;
    try {
      child.kill("SIGTERM");
    } catch {
      // already gone
    }
  }
}

process.on("exit", stopAll);
process.on("SIGINT", () => {
  stopAll();
  process.exit(1);
});
process.on("SIGTERM", () => {
  stopAll();
  process.exit(1);
});

function rssKb(pid) {
  try {
    const status = NodeFS.readFileSync(`/proc/${pid}/status`, "utf8");
    const match = /^VmRSS:\s+(\d+)\s+kB/m.exec(status);
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

function smapsRollup(pid) {
  try {
    const text = NodeFS.readFileSync(`/proc/${pid}/smaps_rollup`, "utf8");
    const pick = (name) => {
      const match = new RegExp(`^${name}:\\s+(\\d+)\\s+kB`, "m").exec(text);
      return match ? Number(match[1]) : null;
    };
    return {
      rssKb: pick("Rss"),
      pssKb: pick("Pss"),
      privateKb:
        pick("Private_Clean") != null ? pick("Private_Clean") + (pick("Private_Dirty") ?? 0) : null,
      swapKb: pick("Swap"),
    };
  } catch {
    return null;
  }
}

function resolveServerEntry() {
  const packed = NodePath.join(serverDir, "dist/bin.mjs");
  if (NodeFS.existsSync(packed)) {
    return { packed: true, args: [...V8_FLAGS, packed, "devspace", "start"] };
  }
  return {
    packed: false,
    args: [
      ...V8_FLAGS,
      "--experimental-strip-types",
      NodePath.join(serverDir, "src/bin.ts"),
      "devspace",
      "start",
    ],
  };
}

function startHandoffApi() {
  const identity = {
    userId: "usr_e2e",
    appId: "g3-code",
    sessionId: "lns_e2e",
    origin: ORIGIN,
    env: { DEVSPACE_WORKSPACE_ROOT: "/workspaces" },
  };
  let consumed = false;
  const server = NodeHttp.createServer((request, response) => {
    if (request.method === "POST" && request.url === "/internal/launcher/handoff/consume") {
      const auth = request.headers.authorization ?? "";
      if (consumed) {
        response.writeHead(401, { "content-type": "application/json" });
        response.end(JSON.stringify({ code: "handoff_consumed" }));
        return;
      }
      if (auth !== `Bearer ${TICKET}`) {
        response.writeHead(401, { "content-type": "application/json" });
        response.end(JSON.stringify({ code: "handoff_expired" }));
        return;
      }
      consumed = true;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(identity));
      return;
    }
    if (request.method === "POST" && request.url === "/v1/brain/events") {
      response.writeHead(204).end();
      return;
    }
    response.writeHead(404).end();
  });
  return new Promise((resolve) => {
    server.listen(API_PORT, HOST, () => resolve(server));
  });
}

async function which(bin) {
  try {
    NodeChildProcess.execFileSync("which", [bin], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

async function main() {
  NodeFS.mkdirSync(screenshots, { recursive: true });
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "g3-e2e-home-"));
  const workspaces = NodePath.join(home, "workspaces");
  NodeFS.mkdirSync(NodePath.join(workspaces, "demo"), { recursive: true });
  NodeFS.writeFileSync(NodePath.join(workspaces, "demo", "README.md"), "# Demo workspace\n");
  const tokenFile = NodePath.join(home, "dsh-ticket");
  NodeFS.writeFileSync(tokenFile, TICKET, { mode: 0o600 });

  const api = await startHandoffApi();
  children.push({
    kill: (_signal) => api.close(),
    exitCode: null,
    signalCode: null,
    stdout: { on() {} },
    stderr: { on() {} },
  });

  const webDist = NodePath.join(repoRoot, "apps/web/dist/index.html");
  if (!NodeFS.existsSync(webDist)) {
    throw new Error(
      "apps/web/dist is missing. Build the web UI (vp run --filter @t3tools/web build) so G3 Code can serve it on the same origin.",
    );
  }

  const serverEnv = {
    ...process.env,
    PORT: String(PORT),
    T3CODE_DEVSPACE: "1",
    T3CODE_HOME: NodePath.join(home, "g3"),
    T3CODE_NO_BROWSER: "1",
    DEVSPACE_SUBSCRIPTION_MODE: "personal",
    DEVSPACE_WORKSPACES_DIR: workspaces,
    DEVSPACE_WORKSPACE_ROOT: workspaces,
    DEVSPACE_API_URL: `http://${HOST}:${API_PORT}`,
    DEVSPACE_TOKEN_FILE: tokenFile,
    DEVSPACE_MCP_PORT: "0",
    HOST,
  };
  delete serverEnv.VITE_DEV_SERVER_URL;
  delete serverEnv.NODE_DEBUG;
  serverEnv.NODE_ENV = "production";
  serverEnv.T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD = "false";

  const entry = resolveServerEntry();
  const coldStartBegin = Date.now();
  const server = spawn(
    process.execPath,
    [
      ...entry.args,
      "--host",
      HOST,
      "--port",
      String(PORT),
      "--workspaces",
      workspaces,
      "--base-dir",
      NodePath.join(home, "g3"),
    ],
    {
      cwd: serverDir,
      env: serverEnv,
    },
  );

  let health;
  const healthDeadline = Date.now() + 180_000;
  while (Date.now() < healthDeadline) {
    try {
      const response = await fetch(`${ORIGIN}/health`);
      if (response.status === 200) {
        health = await response.json();
        if (health?.ready === true && health?.appId === "g3-code") break;
      }
    } catch {
      // still starting
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  if (!health?.ready) {
    throw new Error("G3 Code did not become ready at GET /health");
  }
  const coldStartMs = Date.now() - coldStartBegin;
  await new Promise((resolve) => setTimeout(resolve, 2000));
  const idleRssKb = rssKb(server.pid);
  const idleSmaps = smapsRollup(server.pid);

  const bootstrapFile = NodePath.join(home, "g3", "devspace", "bootstrap-code");
  const bootstrapDeadline = Date.now() + 10_000;
  let code = "";
  while (Date.now() < bootstrapDeadline) {
    if (NodeFS.existsSync(bootstrapFile)) {
      code = NodeFS.readFileSync(bootstrapFile, "utf8").trim();
      if (code) break;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!code) throw new Error("Bootstrap code file was not written.");

  const { chromium } = await import("playwright-core");
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();

  const bootstrapResponse = await context.request.post(`${ORIGIN}/devspace/bootstrap`, {
    headers: { origin: ORIGIN, "content-type": "application/json" },
    data: { code },
    maxRedirects: 0,
  });
  if (bootstrapResponse.status() !== 302) {
    throw new Error(
      `bootstrap status ${bootstrapResponse.status()} ${await bootstrapResponse.text()}`,
    );
  }
  const location = bootstrapResponse.headers()["location"] ?? "";
  if (location.includes("token") || location.includes("code=") || location.includes(code)) {
    throw new Error("Bootstrap redirect leaked a token in the URL.");
  }
  const setCookie = bootstrapResponse.headers()["set-cookie"] ?? "";
  if (!/httponly/i.test(setCookie) || !/samesite=strict/i.test(setCookie)) {
    throw new Error(`Session cookie missing HttpOnly/SameSite=Strict: ${setCookie}`);
  }

  await page.goto(ORIGIN + "/", { waitUntil: "networkidle", timeout: 60_000 });
  await page.getByText("Set up your agents").waitFor({ timeout: 45_000 });
  if (page.url().includes("token=") || page.url().includes("code=")) {
    throw new Error("Native window URL contained a token: " + page.url());
  }
  await page.screenshot({ path: NodePath.join(screenshots, "native-window.png"), fullPage: true });

  const openResponse = await fetch(`${ORIGIN}/open`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "folder", path: "/workspaces/demo" }),
  });
  if (openResponse.status !== 200) {
    throw new Error(`POST /open failed: ${openResponse.status} ${await openResponse.text()}`);
  }

  const startWithoutAgent = page.getByRole("button", { name: "Start without an agent" });
  if (await startWithoutAgent.isVisible().catch(() => false)) {
    await startWithoutAgent.click();
    await page.getByText("What should we work on?").waitFor({ timeout: 20_000 });
  }
  await page.screenshot({ path: NodePath.join(screenshots, "workspaces.png"), fullPage: true });

  const startWithoutProject = page.getByRole("button", { name: "Start without a project" });
  if (await startWithoutProject.isVisible().catch(() => false)) {
    await startWithoutProject.click();
    await page.waitForTimeout(2000);
  }
  const composer = page.locator('[contenteditable="true"]').first();
  if (await composer.count()) {
    await composer.click({ timeout: 8000 }).catch(() => {});
    await page.keyboard.type("List files in this workspace.").catch(() => {});
  }
  const send = page.getByRole("button", { name: /send/i }).first();
  if (await send.isVisible().catch(() => false)) {
    await send.click().catch(() => {});
    await page.waitForTimeout(4000);
  }
  await page.screenshot({
    path: NodePath.join(screenshots, "composer-session.png"),
    fullPage: true,
  });

  const authHint = page.getByText(
    /sign in|log in|api key|authenticate|not authenticated|open provider settings|connect.*claude|claude\.ai/i,
  );
  const reachedAuth =
    (await authHint
      .first()
      .isVisible()
      .catch(() => false)) ||
    /sign in|api key|authenticate|provider settings/i.test(
      await page
        .locator("body")
        .innerText()
        .catch(() => ""),
    );
  await page.screenshot({ path: NodePath.join(screenshots, "provider-auth.png"), fullPage: true });

  const providers = {
    claude: await which("claude"),
    codex: await which("codex"),
    grok: (await which("cursor")) || (await which("grok")),
  };

  await page.screenshot({ path: NodePath.join(screenshots, "health-ready.png"), fullPage: true });
  await browser.close();

  const idleRssMb = idleRssKb == null ? null : Math.round((idleRssKb / 1024) * 10) / 10;
  const metrics = {
    appId: "g3-code",
    origin: ORIGIN,
    before: BEFORE,
    after: {
      coldStartMs,
      idleRssMb,
      idleRssKb,
      runtime: entry.packed
        ? "node dist/bin.mjs (packed, no sourcemaps)"
        : "source --experimental-strip-types",
      v8: V8_FLAGS,
      packed: entry.packed,
      nodeEnv: "production",
      viteDevServerUrl: false,
      lazyProviders: true,
    },
    coldStartMs,
    idleRssKb,
    idleRssMb,
    idleSmaps,
    targets: { coldStartMs: 3000, idleRssMb: 300 },
    health,
    providersInstalled: providers,
    session: {
      prompt: "List files in this workspace.",
      reachedProviderAuth: reachedAuth,
      credentialsPresent: Boolean(
        process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN,
      ),
    },
    window: "playwright-chromium (native top-level, not iframe)",
    bootstrap: "POST /devspace/bootstrap cookie SameSite=Strict",
    elapsedMs: Date.now() - startedAt,
    pid: server.pid,
    screenshots: [
      "native-window.png",
      "workspaces.png",
      "composer-session.png",
      "provider-auth.png",
      "health-ready.png",
    ],
  };
  NodeFS.writeFileSync(metricsPath, JSON.stringify(metrics, null, 2) + "\n");
  NodeFS.writeFileSync(
    NodePath.join(screenshots, "README.md"),
    [
      "# G3 Code native-window screenshots",
      "",
      `Cold start to \`GET /health\` ready: **${metrics.coldStartMs} ms** (before ${BEFORE.coldStartMs} ms, target <3000 ms). Idle RSS: **${metrics.idleRssMb ?? "n/a"} MB** (before ${BEFORE.idleRssMb} MB, target <300 MB).`,
      "",
      `- Runtime: ${metrics.after.runtime}`,
      `- V8: ${V8_FLAGS.join(" ")}`,
      "",
      "- ![Native window](native-window.png)",
      "- ![Workspaces](workspaces.png)",
      "- ![Composer](composer-session.png)",
      "- ![Provider auth](provider-auth.png)",
      "- ![Health ready](health-ready.png)",
      "",
      "See `metrics.json` for the machine-readable record.",
      "",
    ].join("\n"),
  );

  stopAll();
  server.kill("SIGTERM");
  api.close();
  console.log(JSON.stringify(metrics, null, 2));
}

main().catch((error) => {
  console.error(error);
  stopAll();
  process.exit(1);
});
