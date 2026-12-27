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

OS Dev Box runs the server in the foreground and opens its URL in a separate managed window:

```sh
t3 devspace start --subscription pooled --workspaces /workspaces --host 127.0.0.1 --port 3773
t3 devspace start --subscription personal --workspaces /path/to/local/projects
t3 devspace status --subscription pooled
t3 devspace stop --subscription pooled
t3 devspace manifest --output /path/to/g3code-release.json
```

Use the same mode, workspace, data directory, and status-file options for status and stop. Run `t3 devspace --help` for all flags. From a source checkout, replace `t3` with `node apps/server/dist/bin.mjs` after building the server with `vp pack` in `apps/server`.

The server binds to loopback by default. The DevSpace gateway or OS Dev Box forwards access to the user's window. Set `--host` or `DEVSPACE_HOST` if the pod gateway must reach the web server from another container.

## Subscription modes

| Variable                                          | Meaning                                                                                                                                                                          |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DEVSPACE_SUBSCRIPTION_MODE`                      | `pooled` or `personal`. Defaults to pooled when `DEVSPACE_AI_PROXY_URL` is set, otherwise personal.                                                                              |
| `DEVSPACE_AI_PROXY_URL`                           | Pooled mode: base URL of DevSpace ai-proxy. Claude uses `/anthropic/v1/messages`; Codex uses `/codex/v1/responses`.                                                              |
| `DEVSPACE_TOKEN`, `DEVSPACE_TOKEN_FILE`           | Scoped DevSpace user token, required in pooled mode.                                                                                                                             |
| `DEVSPACE_DEFAULT_PROVIDER`                       | `claude` (default) or `codex`.                                                                                                                                                   |
| `DEVSPACE_CLAUDE_MODEL`, `DEVSPACE_CODEX_MODEL`   | Override the default models.                                                                                                                                                     |
| `DEVSPACE_CLAUDE_BINARY`, `DEVSPACE_CODEX_BINARY` | Optional paths to the provider CLIs.                                                                                                                                             |
| `DEVSPACE_MCP_GATEWAY_URL`, `DEVSPACE_MCP_CONFIG` | Optional DevSpace MCP gateway for pooled providers. The config file uses the DevSpace `claudeCode.mcpServers.devspace` format or `mcpServers.devspace`.                          |
| `DEVSPACE_WORKSPACES_DIR`                         | Shared folder. Defaults to `/workspaces` in pooled mode and the current directory in personal mode.                                                                              |
| `T3CODE_HOME`                                     | G3 Code data directory. Defaults to `<workspaces>/.g3code` in pooled mode and `~/.g3code` in personal mode.                                                                      |
| `DEVSPACE_STATUS_FILE`                            | Defaults to `<data directory>/devspace-status-v1.json`.                                                                                                                          |
| `DEVSPACE_MCP_HOST`, `DEVSPACE_MCP_PORT`          | Harness listener. Defaults to `0.0.0.0:3103` in pooled mode and `127.0.0.1:3103` in personal mode.                                                                               |
| `DEVSPACE_MCP_TOKEN`, `DEVSPACE_MCP_TOKEN_FILE`   | Optional separate bearer token for the harness. Otherwise pooled mode uses the DevSpace token, and personal mode generates `<data directory>/devspace/mcp-token` with mode 0600. |
| `DEVSPACE_MCP_ACCESS`                             | Permission mode for dispatched threads. Defaults to `full-access`; also accepts `read-only`, `approval-required`, `auto-accept-edits`, and `auto`.                               |

In **pooled** mode, G3 Code provides locked Claude and Codex providers named as the DevSpace default subscription. The built-in default providers are disabled. The token is injected into the managed provider processes at launch and is not written to settings or returned to clients. The web, desktop, and mobile provider settings replace the credential editor with a read-only notice. If the proxy is unavailable, requests fail; there is no direct fallback.

In **personal** mode, G3 Code runs as a local sidecar and uses the user's own subscriptions and keys through the normal provider settings.

Both modes disable telemetry, the upstream remote-connection service, and the app's own updates.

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
```
