# DevSpace overlay for G3 Code

The DevSpace integration is disabled by default. Set `T3CODE_DEVSPACE=1` or `G3CODE_DEVSPACE=1`, or start the server with `t3 devspace start`, which enables it automatically. Without the flag, T3 Code behaves as upstream.

## Application name

In DevSpace mode the app is named **G3 Code**. To change the default, edit one line in
[`packages/shared/src/devspaceBrand.ts`](../../packages/shared/src/devspaceBrand.ts):

```ts
export const DEVSPACE_CODE_APP_NAME = "G3 Code";
```

Rebuild after changing that line. To change the name without rebuilding, set an environment
variable on the server and restart it:

```sh
DEVSPACE_CODE_APP_NAME="Custom Code" t3 devspace start --subscription personal
```

The environment variable takes precedence over the constant. The server sends the name to the
web UI when it serves the page. The name applies to the sidebar, logos, icons, page and window
titles, interface text and translations, provider settings, CLI, status, and release metadata.
With DevSpace mode off, the app keeps its upstream name.

Renaming does not move existing data or break integrations. The stable app identifier
`appId: "g3-code"`, the `.g3code` data directory, the `t3` command, and the `T3CODE_*` and
`G3CODE_DEVSPACE` environment variables stay the same. Status and release metadata include
`displayName` and a derived `brandSlug` (for example, `custom-code`).

## Launch contract

OS Dev Box **spawns G3 Code as its own native window** (a Tauri `WebviewWindow`, a top-level browser window in web mode, or the t3code desktop app if `T3CODE_DESKTOP_BIN` / `apps/desktop` is present). G3 Code is **not** an iframe inside Dev Box.

One documented command the launcher can spawn with `PORT` and env:

```sh
PORT=3773 T3CODE_DEVSPACE=1 node --max-old-space-size=384 --max-semi-space-size=8 \
  apps/server/dist/bin.mjs devspace start --subscription pooled --workspaces /workspaces --host 127.0.0.1
```

Pack with `T3CODE_PACK_SOURCEMAP=0 vp pack` in `apps/server` (V8 keeps every loaded module's source resident; skip maps). The process always serves `apps/web/dist` on the same origin; `VITE_DEV_SERVER_URL` is ignored. Provider CLI health checks wait until the first thread/session. `--port` wins over `DEVSPACE_PORT`, then `PORT`, then `3773`.

```sh
t3 devspace start --subscription personal --workspaces /path/to/local/projects
t3 devspace status --subscription pooled
t3 devspace stop --subscription pooled
t3 devspace manifest --output /path/to/g3code-release.json
```

The process does not open a pairing URL (that would put a token in the query string). It writes a one-time bootstrap code to `$T3CODE_HOME/devspace/bootstrap-code` (mode 0600; override with `DEVSPACE_BOOTSTRAP_FILE`).

### Native window + bootstrap (no token in the URL)

1. Spawn the command above. Header `Authorization: Bearer dsh_…` or `DEVSPACE_TOKEN_FILE` (mode 0600) is consumed at process start.
2. Probe `GET {origin}/health` until `200` with `{ ok, ready, appId: "g3-code" }`.
3. Read the bootstrap code from the 0600 file (never log it, never put it in a URL).
4. Open a **top-level** window at the G3 origin and `POST /devspace/bootstrap` with JSON `{ "code": "…" }` or a form body `code=…` (Origin-bound, single-use, ≤60 s).
5. The response is `302 Location: /` plus `Set-Cookie: …; HttpOnly; SameSite=Strict`. Follow the redirect into the app.
6. Deep-link with `POST /open` `{ kind: "folder"|"file"|"project", path }` under `/workspaces`.

`GET /devspace/bootstrap` is `405`. Query parameters `token`, `ticket`, and `code` are rejected on every route.

`DEVSPACE_LAUNCH_WINDOW=browser` records that the host should open a browser window; `desktop` uses `T3CODE_DESKTOP_BIN` or `apps/desktop/scripts/start-electron.mjs` when present. Default `none` means the Dev Box Tauri window owns the launch.

### Dev Box launcher env

```sh
export T3CODE_DEVSPACE=1
export DEVSPACE_SUBSCRIPTION_MODE=pooled
export DEVSPACE_AI_PROXY_URL=http://127.0.0.1:8080
export DEVSPACE_API_URL=http://127.0.0.1:3001
export DEVSPACE_WORKSPACE_ROOT=/workspaces
export DEVSPACE_SKILLS_DIR=/workspaces/.devspace/skills
export DEVSPACE_BRAIN_DIR=/workspaces/.devspace/brain
export DEVSPACE_MCP_GATEWAY_URL=http://127.0.0.1:3200/mcp
export DEVSPACE_TOKEN_FILE=/path/to/0600/dsh-ticket
PORT=3773 t3 devspace start --subscription pooled --workspaces /workspaces --host 127.0.0.1
```

The process consumes the one-time `dsh_` ticket at `POST /internal/launcher/handoff/consume` (Authorization header only). CSP is `frame-ancestors 'none'` with `X-Frame-Options: DENY` so the UI cannot be iframed. Set `DEVSPACE_FRAME_ANCESTORS` / `DEVELOPER_ORIGIN` / `ADMIN_ORIGIN` only if you intentionally re-enable framing.

Installed provider CLIs (Claude Code, Codex, Grok Build / Cursor, and the other T3 drivers) are used when present. Pooled mode still locks Claude and Codex through the DevSpace AI proxy.

End-to-end screenshots from Playwright driving the real window: [screenshots/](screenshots/).

## Subscription modes

| Variable                                                             | Meaning                                                                                                                                                                          |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DEVSPACE_SUBSCRIPTION_MODE`                                         | `pooled` or `personal`. Defaults to pooled when `DEVSPACE_AI_PROXY_URL` is set, otherwise personal.                                                                              |
| `DEVSPACE_AI_PROXY_URL`                                              | Pooled mode: base URL of the DevSpace AI proxy (typically `http://127.0.0.1:8080`). Claude is sent to `{proxy}/anthropic`; Codex to `{proxy}/codex/v1`.                          |
| `DEVSPACE_TOKEN`, `DEVSPACE_TOKEN_FILE`                              | Scoped DevSpace user token (`dsp_…`), or a one-time launcher ticket (`dsh_…`). A `dsh_` file must be mode 0600. Required in pooled mode unless a handoff ticket is present.      |
| `DEVSPACE_API_URL`                                                   | DevSpace API origin for handoff consume and brain events. Defaults to `http://127.0.0.1:3001`.                                                                                   |
| `DEVSPACE_DEFAULT_PROVIDER`                                          | `claude` (default) or `codex`.                                                                                                                                                   |
| `DEVSPACE_CLAUDE_MODEL`, `DEVSPACE_CODEX_MODEL`                      | Override the default models.                                                                                                                                                     |
| `DEVSPACE_CLAUDE_BINARY`, `DEVSPACE_CODEX_BINARY`                    | Optional paths to the provider CLIs.                                                                                                                                             |
| `DEVSPACE_MCP_GATEWAY_URL`, `MCP_GATEWAY_URL`, `DEVSPACE_MCP_CONFIG` | DevSpace MCP gateway registered as the `devspace` MCP server for agents.                                                                                                         |
| `WORKSPACE_ROOT`, `DEVSPACE_WORKSPACE_ROOT`                          | Shared folder. Defaults to `/workspaces` in pooled mode (and becomes the process cwd) and the current directory in personal mode.                                                |
| `DEVSPACE_WORKSPACES_DIR`                                            | Overrides the resolved workspace root with an absolute path.                                                                                                                     |
| `DEVSPACE_SKILLS_DIR`, `DEVSPACE_BRAIN_DIR`                          | Skills and brain directories. Defaults to `/workspaces/.devspace/skills` and `/workspaces/.devspace/brain`.                                                                      |
| `DEVELOPER_ORIGIN`, `ADMIN_ORIGIN`, `DEVSPACE_FRAME_ANCESTORS`       | Optional extra origins allowed to frame the UI. Native-window mode defaults to `frame-ancestors 'none'` (not an iframe).                                                         |
| `DEVSPACE_LAUNCH_WINDOW`                                             | `none` (default; Tauri/launcher owns the window), `browser`, or `desktop`.                                                                                                       |
| `DEVSPACE_BOOTSTRAP_FILE`                                            | Path of the 0600 single-use bootstrap code (default `$T3CODE_HOME/devspace/bootstrap-code`).                                                                                     |
| `T3CODE_DESKTOP_BIN`                                                 | Optional t3code desktop executable to spawn when `DEVSPACE_LAUNCH_WINDOW=desktop`.                                                                                               |
| `PORT`, `DEVSPACE_PORT`                                              | Listen port. `--port` wins, then `DEVSPACE_PORT`, then `PORT`, then `3773`.                                                                                                      |
| `T3CODE_HOME`                                                        | G3 Code data directory. Defaults to `<workspaces>/.g3code` in pooled mode and `~/.g3code` in personal mode.                                                                      |
| `DEVSPACE_STATUS_FILE`                                               | Defaults to `<data directory>/devspace-status-v1.json`.                                                                                                                          |
| `DEVSPACE_MCP_HOST`, `DEVSPACE_MCP_PORT`                             | Harness listener. Defaults to `0.0.0.0:3103` in pooled mode and `127.0.0.1:3103` in personal mode.                                                                               |
| `DEVSPACE_MCP_TOKEN`, `DEVSPACE_MCP_TOKEN_FILE`                      | Optional separate bearer token for the harness. Otherwise pooled mode uses the DevSpace token, and personal mode generates `<data directory>/devspace/mcp-token` with mode 0600. |
| `DEVSPACE_MCP_ACCESS`                                                | Permission mode for dispatched threads. Defaults to `full-access`; also accepts `read-only`, `approval-required`, `auto-accept-edits`, and `auto`.                               |

In **pooled** mode, G3 Code provides locked Claude and Codex providers named as the DevSpace default subscription. The built-in default providers are disabled. The token is injected into the managed provider processes at launch and is not written to settings or returned to clients. The web, desktop, and mobile provider settings replace the credential editor with a read-only notice. If the proxy is unavailable, requests fail; there is no direct fallback.

The DevSpace AI proxy must listen on **8080** (or the URL in `DEVSPACE_AI_PROXY_URL`) and accept the scoped `dsp_…` user token. G3 Code injects these process env vars into the CLIs (never into settings or logs):

| CLI         | Env G3 Code sets                                                                                           | Proxy path the CLI calls |
| ----------- | ---------------------------------------------------------------------------------------------------------- | ------------------------ |
| Claude Code | `ANTHROPIC_BASE_URL={proxy}/anthropic`, `ANTHROPIC_AUTH_TOKEN={dsp_ token}` (`ANTHROPIC_API_KEY` is unset) | `{proxy}/anthropic`      |
| Codex       | `DEVSPACE_CODEX_TOKEN={dsp_ token}`, `config.toml` `model_providers.devspace.base_url={proxy}/codex/v1`    | `{proxy}/codex/v1`       |

Do not point the CLIs at `api.anthropic.com` or `api.openai.com` in pooled mode. Personal mode does not set these; the user signs in through the normal provider settings (API key or OAuth).

In **personal** mode, G3 Code runs as a local sidecar and uses the user's own subscriptions and keys through the normal provider settings.

Both modes disable telemetry, the upstream remote-connection service, and the app's own updates.

## RAM and cold start

DevSpace densifies ~25–30 users per 32 GB node. Idle RSS and time-to-`GET /health` are the budget.

|            | Before (source `bin.ts`, default V8) | Target   | How                                                                                           |
| ---------- | ------------------------------------ | -------- | --------------------------------------------------------------------------------------------- |
| Cold start | 4842 ms                              | <3000 ms | Packed `dist/bin.mjs`, no Vite, no sourcemaps, lazy provider probes                           |
| Idle RSS   | 591.9 MB                             | <300 MB  | Same pack + `--max-old-space-size=384 --max-semi-space-size=8` (never `--enable-source-maps`) |

`t3 devspace start` unsets `VITE_DEV_SERVER_URL`, sets `NODE_ENV=production`, and skips auto-bootstrapping a project from cwd. Provider CLI `--version` probes wait until the first thread (set `T3CODE_DEVSPACE_EAGER_PROVIDERS=1` to restore the old behaviour). V8 flags must be on the `node` argv or `NODE_OPTIONS` **when the process is spawned**; they cannot be applied afterwards. Do not pass `--enable-source-maps`. Recorded numbers: [screenshots/metrics.json](screenshots/metrics.json).

## Shared workspaces and MCP harness

Mount the same Longhorn ReadWriteMany volume at `/workspaces` in the user's OpenBot and G3 Code pods. In personal mode, point both apps at the same local folder.

OpenBot connects to `POST /mcp` on the harness port using Streamable HTTP and `Authorization: Bearer <token>`. Browser-origin requests are rejected.

| Tool                | Arguments                                                                                                               |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `list_threads`      | Optional `project`, `limit`, `cursor`                                                                                   |
| `create_thread`     | `project`; optional `prompt`, `title`, `provider`, `model`, `worktree`, `branch`, `existingWorktree`, `clientRequestId` |
| `send_prompt`       | `threadId`, `prompt`; optional `mode` (`queue`, `auto`, `steer`), `clientRequestId`                                     |
| `get_thread_status` | `threadId`; optional `messages`, `afterPosition`                                                                        |

`project` is a project id or a path inside the shared folder. A new folder is registered as a project automatically. Git repositories with a commit get a separate worktree by default. Set `worktree` to a base ref to choose where the worktree starts, or to `false` to work directly in the project folder. `branch` names the new branch. Send multiple `create_thread` calls to run threads in parallel. Worktrees are created under `<data directory>/worktrees`, which is inside the shared folder by default in pooled mode.

## Status, updates, and rollback

The status file is replaced atomically every two seconds. It contains `running`, `ready`, `idle`, `inUse`, `activeThreads`, `pid`, `processStartId`, `updatedAt`, the web and MCP URLs, and release metadata. A clean stop writes `running: false` and `pid: null`. Treat the server as stopped if the PID is dead or the process start identifier no longer matches, and as unhealthy if the heartbeat is older than ten seconds. The same status is available from the authenticated `GET /health` endpoint on the harness port.

For an update or rollback, OS Dev Box should wait until `idle` is true, run `t3 devspace stop`, select the image or binary recorded by Admin Releases, and start it with `--expect-version <version>`. The release manifest contains `appId: "g3-code"`, `displayName`, `brandSlug`, `releaseAppId: "t3code"`, and a version of the form `<upstream>-devspace.<N>`. Set `DEVSPACE_RELEASE_CHANNEL` (`stable`, `beta`, or `canary`), `DEVSPACE_UPSTREAM_COMMIT`, and `DEVSPACE_PREVIOUS_VERSION` to fill in deployment metadata. Back up the data directory before updating, because an older release may not read a database migrated by a newer one.

## Upstream files touched

DevSpace code lives in `apps/server/src/devspace/` and `apps/web/src/devspace/`, with the shared brand name in `packages/shared/src/devspaceBrand.ts`. Keep these hooks small when merging upstream:

- `apps/server/src/binMain.ts`: `t3 devspace` command.
- `apps/server/src/cli/config.ts`, `apps/server/src/os-jank.ts`: data directory.
- `apps/server/src/policy/ManagedPolicy.ts`: DevSpace policy and locks.
- `apps/server/src/serverSettings.ts`: hide managed provider details from clients.
- `apps/server/src/provider/Drivers/ClaudeHome.ts`, `apps/server/src/provider/Drivers/CodexHomeLayout.ts`, `apps/server/src/provider/CodexProvider.ts`, `apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts`, `apps/server/src/textGeneration/CodexTextGeneration.ts`: pooled provider environments.
- `apps/server/src/server.ts`: start and stop the harness and status file.
- `apps/web/src/components/settings/ProviderSettingsPanel.tsx`, `apps/mobile/src/features/settings/SettingsProviderRouteScreen.tsx`: read-only subscription view.

- `apps/server/src/http.ts`: send the configured brand, page title, manifest, and icons to the web UI.
- `apps/server/vite.config.ts`, `apps/web/vite.config.ts`, `apps/desktop/vite.config.ts`: apply runtime branding to application text through `scripts/lib/devspace-brand-plugin.ts`.
- `apps/web/src/branding.ts`, `apps/web/src/branding.logic.ts`, `apps/web/src/components/sidebar/SidebarChrome.tsx`, `apps/web/src/components/T3Wordmark.tsx`, `apps/web/src/components/T3AppIcon.tsx`, `apps/web/src/components/wrapped/`: titles, sidebar, and logos.
- `apps/desktop/src/app/DesktopEnvironment.ts`, `packages/contracts/src/ipc.ts`: desktop branding.
- `apps/server/src/rawAsset.ts`, `apps/server/src/provider/CodexAuthCallbackPage.ts`: server-rendered pages.
- `packages/shared/package.json`: export the central brand configuration.

## Syncing and versioning

- [sync skill](../../.cursor/skills/sync/SKILL.md): update this fork from `pingdotgg/t3code`, resolve conflicts while preserving DevSpace changes, and record notable upstream updates.
- [versioning skill](../../.cursor/skills/versioning/SKILL.md): choose the next version, update release metadata, and publish or roll back a release.
- [Release notes](RELEASE_NOTES.md): upstream highlights, DevSpace changes, and upgrade and rollback notes.

Both skills are also available through `.agents/skills/sync` and `.agents/skills/versioning`, which link to the same files.

## Tests

```sh
cd apps/server
vp test run src/devspace
node --experimental-strip-types src/devspace/verify-e2e.mjs
```
