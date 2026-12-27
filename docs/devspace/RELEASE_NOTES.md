# G3 Code Release Notes

All notable changes to the DevSpace G3 Code fork are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Upstream-Anchored SemVer](../../.cursor/skills/versioning/SKILL.md).

## [Unreleased]

### Upstream Highlights

### DevSpace Changes

### Upgrade/Rollback Notes

## [0.1.18-devspace.1] - 2026-12-27

Initial G3 Code DevSpace release, based on T3 Code `0.1.18` at
[`e161081249`](https://github.com/pingdotgg/t3code/commit/e161081249813e72ec89ce90d3065544e9607bb1).
This version is prepared in the repository; no release tag has been published yet.

### Upstream Highlights

- Updated the fork from T3 Code `0.1.17` (`dc556cf7f0`) to `0.1.18`
  (`e161081249`), preserving the DevSpace overlay.
- Added built-in GitHub Copilot support, including sign-in and usage tracking.
- Added the ability to move a thread to another project with the project picker.
- Added `t3 thread start --local` to start a thread in the project folder.
- Desktop can keep agents running when the app is closed to the tray.
- Added T3 Code Wrapped 2026.
- Agents can see usage limits when the user allows it, and users can find and stop sharing
  shared threads from Settings.
- The latest sync, from `e90224daa6` to `e161081249`, also updated upstream environment,
  orchestration, RPC, and MCP contracts.

### DevSpace Changes

#### Added

- DevSpace mode, enabled with `T3CODE_DEVSPACE=1`, `G3CODE_DEVSPACE=1`, or `t3 devspace start`.
  With DevSpace mode off, the app keeps upstream T3 Code behavior and branding.
- Pooled subscription mode with locked Claude and Codex providers routed through the DevSpace
  AI proxy, and personal mode as a local sidecar using the user's own subscriptions.
- Shared workspaces and an authenticated MCP harness for listing threads, creating threads,
  sending prompts, and checking status, including parallel threads in separate Git worktrees.
- Configurable application name through `DEVSPACE_CODE_APP_NAME`, defaulting to **G3 Code**.
- Release manifest, status reporting, and `--expect-version` for updates and rollbacks managed
  by OS Dev Box and Admin Releases.
- Repository skills for [upstream sync](../../.cursor/skills/sync/SKILL.md) and
  [versioning](../../.cursor/skills/versioning/SKILL.md).

#### Changed

- DevSpace mode disables telemetry, the upstream remote-connection service, and the app's own
  updates.

### Upgrade/Rollback Notes

- This is the first G3 Code release, so there is no previous DevSpace version to roll back to.
- Launch contract, status schema, and MCP protocol versions are all `1`.
- Back up the data directory before upgrading. This upstream base includes database migrations
  188 (message search text) and 189 (shared-session subagent indexes); an older build may not
  read a database after newer migrations.
- Native mobile apps retain their upstream branding.
- Before registering this release, check that Admin Releases accepts the `-devspace.<N>`
  version suffix. As of 2026-12-27, the DevSpace API accepts only plain `MAJOR.MINOR.PATCH`
  versions.

[Unreleased]: https://github.com/abdelrahmangasser555/t3code/compare/v0.1.18-devspace.1...devspace
[0.1.18-devspace.1]: https://github.com/abdelrahmangasser555/t3code/releases/tag/v0.1.18-devspace.1
