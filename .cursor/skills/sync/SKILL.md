---
name: sync
description: Sync the DevSpace G3 Code fork with upstream pingdotgg/t3code while preserving DevSpace changes, and record release notes for notable upstream updates.
---

# Sync G3 Code with upstream T3 Code

Use this skill whenever updating this fork from T3 Code. The goal is a clean sync with no unresolved conflicts and no lost DevSpace behavior. DevSpace behavior wins when it conflicts with an upstream change; unrelated upstream changes and fixes must still be kept.

Run commands from the repository root. Use Bash.

## Branches and remotes

| Remote / branch                                                     | Purpose                                                           |
| ------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `upstream` → `https://github.com/pingdotgg/t3code.git`, `main`      | Original T3 Code. Fetch only; never push to `upstream`.           |
| `origin` → `https://github.com/abdelrahmangasser555/t3code`, `main` | Mirror of upstream `main`. Keep it free of DevSpace commits.      |
| `origin/devspace`                                                   | DevSpace integration branch. All DevSpace PRs target this branch. |
| Overlay branch, for example `feat/devspace-g3code-overlay`          | Work branch for a PR into `devspace`.                             |

Flow: `pingdotgg/t3code:main` → `abdelrahmangasser555/t3code:main` → `devspace` → overlay branch.

## Workflow

### 1. Prepare and record the current state

```bash
git status --short
git remote -v
git remote get-url upstream >/dev/null 2>&1 || git remote add upstream https://github.com/pingdotgg/t3code.git
git fetch origin
git fetch upstream main
```

Start with a clean working tree. Commit or safely save local work first. Check that `origin` points to the user's fork.

Choose the branch to sync:

- If an overlay PR is open and `origin/devspace` is still a pure mirror of upstream, sync that overlay branch.
- If `origin/devspace` already contains merged DevSpace work, create a new sync branch from it: `git switch -c sync/t3code-YYYY-MM-DD origin/devspace`. Other open overlay branches are updated after that sync PR is merged.
- If an open overlay branch must be synced immediately and `origin/devspace` already contains DevSpace work, sync `devspace` first through its own PR, then update the overlay branch onto the updated `origin/devspace`.

```bash
BRANCH=$(git branch --show-current)
BEFORE=$(git rev-parse HEAD)
OLD_BASE=$(git merge-base HEAD origin/main)
NEW_BASE=$(git rev-parse upstream/main)
git branch "backup/pre-sync-$(date +%Y%m%d-%H%M%S)" "$BEFORE"
git diff --name-status "$OLD_BASE" "$BEFORE"
```

Pin `NEW_BASE` for the whole sync. If `OLD_BASE` equals `NEW_BASE`, there is nothing to sync. Save the inventory of changed files before continuing.

### 2. Inspect incoming upstream changes

```bash
git log --oneline "$OLD_BASE..$NEW_BASE"
git diff --name-only "$OLD_BASE" "$NEW_BASE" -- .github/workflows/
git show "$OLD_BASE:apps/server/package.json" | grep '"version"'
git show "$NEW_BASE:apps/server/package.json" | grep '"version"'
git diff --name-status "$OLD_BASE" "$NEW_BASE" -- apps/server/src/persistence/Migrations apps/server/src/persistence/Migrations.ts packages/contracts pnpm-lock.yaml
```

Preview conflicts without changing the working tree:

```bash
git merge-tree --write-tree --name-only HEAD "$NEW_BASE"
```

A nonzero exit means there are conflicts to resolve during integration. It is not a reason to discard either side.

### 3. Update the fork's `main`

**GitHub OAuth `workflow` scope:** GitHub rejects pushes containing changes to `.github/workflows/` when the token lacks the `workflow` scope (the error says GitHub is refusing to allow an OAuth App to create or update a workflow without the workflow scope). If the incoming diff touches `.github/workflows/`, sync `main` on GitHub first:

1. Open <https://github.com/abdelrahmangasser555/t3code>, select `main`, and use **Sync fork → Update branch**. The server-side API is an alternative: `gh api --method POST repos/abdelrahmangasser555/t3code/merge-upstream -f branch=main`.
2. Fetch the result and rebase onto `origin/main` (or merge it, as described below):

```bash
git fetch origin
git merge-base --is-ancestor "$NEW_BASE" origin/main && echo "origin/main is synced"
```

If the API call also fails for lack of permission, ask the owner to use **Sync fork → Update branch**. Do not remove, revert, or rewrite upstream workflow files to get a push through. If a later push of `devspace` or the overlay branch fails with the same error, stop and ask the owner to update that branch through GitHub or to provide credentials with the `workflow` scope.

If no workflow files changed, fast-forward the fork's `main`:

```bash
git push origin "$NEW_BASE:refs/heads/main"
git fetch origin
```

Never force-push `main`. If `main` has diverged from upstream, stop and inspect why; `main` should contain only upstream commits.

### 4. Update `devspace`

If `origin/devspace` is an ancestor of the new upstream commit and contains no DevSpace work, fast-forward it:

```bash
if git merge-base --is-ancestor origin/devspace "$NEW_BASE"; then
  git push origin "$NEW_BASE:refs/heads/devspace"
  git fetch origin
fi
```

If `origin/devspace` already contains DevSpace work, **do not rewrite or force-push `devspace`**. Bring upstream into it through the sync branch created in step 1 and a PR into `devspace`, as described in step 5.

### 5. Integrate into the overlay or sync branch

**Unmerged overlay branch, based directly on upstream:** rebase only the DevSpace commits onto the pinned upstream commit:

```bash
git rebase --onto "$NEW_BASE" "$OLD_BASE" "$BRANCH"
```

**Sync branch created from a `devspace` branch that already contains DevSpace work:** merge the pinned upstream commit into the sync branch. This keeps the shared history intact and lets the PR merge without rewriting `devspace`:

```bash
git merge --no-ff "$NEW_BASE"
```

**Another open overlay branch after a sync PR merged into `devspace`:** record the previous `devspace` commit that the overlay branch was based on as `OLD_DEVSPACE`, then replay only that branch's commits:

```bash
git fetch origin
OLD_DEVSPACE=$(git merge-base "$BEFORE" origin/devspace)
git log --oneline "$OLD_DEVSPACE..$BEFORE"
git rebase --onto origin/devspace "$OLD_DEVSPACE" "$BRANCH"
```

Check the listed commits before rebasing. If the earlier overlay was squash-merged and some of its commits appear again, set `OLD_DEVSPACE` to the last commit whose changes are already in `devspace`.

Resolve conflicts with the rules below, then continue:

```bash
git add <resolved-files>
git rebase --continue    # for a rebase
git commit               # for a merge, after staging all resolutions
```

If the result cannot preserve DevSpace behavior, run `git rebase --abort` or `git merge --abort`, return to the backup branch, and report the problem to the owner.

If dependencies changed, run `pnpm install --frozen-lockfile`.

### 6. Verify that nothing was lost

```bash
git ls-files -u
git diff --check "$NEW_BASE" HEAD
git diff --name-status "$OLD_BASE" "$BEFORE" > /tmp/devspace-before.txt
git diff --name-status "$NEW_BASE" HEAD > /tmp/devspace-after.txt
diff -u /tmp/devspace-before.txt /tmp/devspace-after.txt

git diff --name-only --diff-filter=d -z "$NEW_BASE" HEAD | xargs -0 -r git grep -n -I -E '^(<<<<<<< |=======$|>>>>>>> |\|\|\|\|\|\|\| )' --
```

There must be no unmerged files and no conflict markers. Explain every difference between the two inventories. Compare DevSpace-owned files with the backup; only intentional sync edits, such as release notes or a version change, should differ:

```bash
git diff --stat "$BEFORE" HEAD -- DEVSPACE-FORK.md packages/shared/src/devspaceBrand.ts apps/server/src/devspace apps/web/src/devspace scripts/lib/devspace-brand-plugin.ts docs/devspace .cursor/skills/sync .cursor/skills/versioning .agents/skills/sync .agents/skills/versioning
git diff "$NEW_BASE" HEAD -- $(git diff --name-only --diff-filter=M "$NEW_BASE" HEAD)
```

For a linear rebase, `git range-diff "$OLD_BASE".."$BEFORE" "$NEW_BASE"..HEAD` shows how each DevSpace commit changed. Review every hook, including files that Git merged automatically: a clean textual merge can still bypass a hook.

Run the [verification commands](#verification). Then write release notes as described below.

### 7. Push and open or update the PR

Push only to `origin`, and only when the user has authorized pushing.

```bash
git push origin "HEAD:refs/heads/$BRANCH"
```

If a rebase rewrote an existing overlay branch, use a lease tied to the commit recorded before the sync:

```bash
git push --force-with-lease="refs/heads/$BRANCH:$BEFORE" origin "HEAD:refs/heads/$BRANCH"
```

Never force-push `main` or `devspace`. Open a PR into `abdelrahmangasser555/t3code` with base `devspace`, or update the existing PR. List the old and new upstream commits, conflicts and their resolutions, and verification results. Do not merge the PR unless the owner asks. Prefer a merge commit or rebase merge for PRs into `devspace` so the history remains easy to trace.

## Conflict resolution rules

Regenerate the current inventory on every sync with `git diff --name-status "$OLD_BASE" "$BEFORE"`. After a sync, `git diff --name-status origin/main...HEAD` shows the current overlay. Added files (`A`) are DevSpace-owned; modified files (`M`) are upstream files with DevSpace hooks. If a new DevSpace change adds or modifies another file, update the lists in this skill in the same PR.

**Git reverses "ours" and "theirs" during a rebase.**

| Operation                             | `--ours` / stage 2 | `--theirs` / stage 3           |
| ------------------------------------- | ------------------ | ------------------------------ |
| Rebase onto upstream                  | Upstream           | DevSpace commit being replayed |
| Merge upstream into a DevSpace branch | DevSpace           | Upstream                       |

Never resolve the whole tree with `-X ours`, `-X theirs`, or a blanket checkout. Inspect each conflict with `git diff --name-only --diff-filter=U`.

### Always keep ours: DevSpace-owned files

Keep the DevSpace version of these files:

- `DEVSPACE-FORK.md`
- `packages/shared/src/devspaceBrand.ts` — central application name and brand helpers.
- `apps/server/src/devspace/**` — CLI, configuration, policies, MCP harness, runtime, branding, release metadata, and tests:
  - `brand.test.ts`, `brand.ts`, `cli.ts`, `config.ts`, `devspace.test.ts`, `harness.ts`, `nativeMcp.ts`, `policy.ts`, `release.ts`, `runtime.ts`, `serverLayer.ts`.
- `apps/web/src/devspace/**` — currently `apps/web/src/devspace/ManagedSubscription.tsx`.
- `scripts/lib/devspace-brand-plugin.ts` — build plugin for runtime branding.
- `docs/devspace/**` — `docs/devspace/README.md` and `docs/devspace/RELEASE_NOTES.md`.
- `.cursor/skills/sync/**` and `.cursor/skills/versioning/**`.
- `.agents/skills/sync` and `.agents/skills/versioning` — symlinks to the two Cursor skills.

To restore a conflicted DevSpace-owned file:

```bash
git checkout --theirs -- <path>   # during a rebase onto upstream
git checkout --ours -- <path>     # during a merge of upstream into DevSpace
git add <path>
```

If upstream deleted or renamed an internal module that DevSpace code imports, keep the DevSpace file and adapt its imports to the new upstream API. If upstream creates a file at the same path, preserve the DevSpace behavior and stop to ask the owner if both cannot coexist. Never replace the configured brand name, stable identifiers (`g3-code`, `t3code`), or release history.

### Merge carefully: upstream files with DevSpace hooks

Start from the new upstream version of the file and reapply the DevSpace hook. Keep every hook gated so that, with DevSpace mode off, the app behaves like upstream T3 Code. If upstream moved or renamed the hooked code, move the hook to the new location. If upstream deleted the feature, stop and ask the owner before removing a DevSpace capability.

| Upstream file                                                       | DevSpace hook to preserve                                                                                                |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `apps/desktop/src/app/DesktopEnvironment.ts`                        | `resolveDesktopAppBranding` returns the DevSpace name and `devspace: true` when branding is active.                      |
| `apps/desktop/vite.config.ts`                                       | Adds `devspaceBrandPlugin()` to the desktop build.                                                                       |
| `apps/mobile/src/features/settings/SettingsProviderRouteScreen.tsx` | Shows a read-only notice instead of credential settings for locked DevSpace providers.                                   |
| `apps/server/src/binMain.ts`                                        | Dispatches `t3 devspace ...` to `runDevspaceCli`.                                                                        |
| `apps/server/src/cli/config.ts`                                     | Calls `rememberDevspaceBaseDir(baseDir)` so DevSpace knows the resolved data directory.                                  |
| `apps/server/src/http.ts`                                           | Serves the DevSpace icon and branded HTML, manifest, and other branded assets.                                           |
| `apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts`         | Wraps the Codex app-server environment in `devspaceCodexEnvironment`.                                                    |
| `apps/server/src/os-jank.ts`                                        | `resolveBaseDir` returns the DevSpace data directory in DevSpace mode.                                                   |
| `apps/server/src/policy/ManagedPolicy.ts`                           | Applies `devspacePolicyDocument` and `enforceDevspaceLocks`, including pooled-provider locks.                            |
| `apps/server/src/provider/CodexAuthCallbackPage.ts`                 | Escapes the description on the Codex sign-in callback page in DevSpace mode.                                             |
| `apps/server/src/provider/CodexProvider.ts`                         | Applies `devspaceCodexEnvironment` to Codex app-server and process environments.                                         |
| `apps/server/src/provider/Drivers/ClaudeHome.ts`                    | Applies `devspaceClaudeEnvironment` on every return path of `makeClaudeEnvironment` and `mergeClaudeProcessEnvironment`. |
| `apps/server/src/provider/Drivers/CodexHomeLayout.ts`               | Routes the Codex home environment through `devspaceCodexEnvironment` before setting `CODEX_SQLITE_HOME`.                 |
| `apps/server/src/rawAsset.ts`                                       | Replaces upstream branding in bundled server assets in DevSpace mode.                                                    |
| `apps/server/src/server.ts`                                         | Starts the DevSpace MCP harness and status reporting when `devspaceEnabled()`.                                           |
| `apps/server/src/serverSettings.ts`                                 | Wraps client-facing settings redaction with `hideDevspaceSettings`.                                                      |
| `apps/server/src/textGeneration/CodexTextGeneration.ts`             | Applies `devspaceCodexEnvironment` to Codex text generation.                                                             |
| `apps/server/vite.config.ts`                                        | Adds `devspaceBrandPlugin()` to the server build.                                                                        |
| `apps/web/src/branding.logic.ts`                                    | Makes `resolveServerBackedAppDisplayName` return the DevSpace base name.                                                 |
| `apps/web/src/branding.ts`                                          | Sets `APP_BASE_NAME` and `APP_DISPLAY_NAME` to the DevSpace name.                                                        |
| `apps/web/src/components/T3AppIcon.tsx`                             | Renders the DevSpace app icon.                                                                                           |
| `apps/web/src/components/T3Wordmark.tsx`                            | Renders the DevSpace name as the wordmark.                                                                               |
| `apps/web/src/components/settings/ProviderSettingsPanel.tsx`        | Renders `ManagedSubscription` for DevSpace-managed providers.                                                            |
| `apps/web/src/components/sidebar/SidebarChrome.tsx`                 | Shows the DevSpace name in the sidebar.                                                                                  |
| `apps/web/src/components/wrapped/WrappedPage.tsx`                   | Shows the DevSpace name on the Wrapped page.                                                                             |
| `apps/web/src/components/wrapped/shareCard.ts`                      | Draws the DevSpace name on the Wrapped share card.                                                                       |
| `apps/web/vite.config.ts`                                           | Brands development HTML and adds `devspaceBrandPlugin()` outside test mode.                                              |
| `packages/contracts/src/ipc.ts`                                     | Adds the optional `devspace` field to `DesktopAppBranding` and its schema.                                               |
| `packages/shared/package.json`                                      | Exports `./devspaceBrand`.                                                                                               |
| `vite.config.ts`                                                    | Adds lint overrides scoped to `apps/server/src/devspace/**`.                                                             |

Additional rules:

- **Security and isolation:** pooled mode must continue to route Claude and Codex through the DevSpace proxy, keep credentials hidden, and fail if the proxy is unavailable. If upstream adds a new provider launch path, check whether it also needs the DevSpace environment wrapper.
- **Branding:** keep the name in `DEVSPACE_CODE_APP_NAME`. Check new upstream UI for user-visible "T3 Code" text and make sure DevSpace mode displays the configured name. Preserve upstream license and trademark notices.
- **Lockfiles and generated files:** take upstream's version and regenerate with the repository's package manager if DevSpace also changed dependencies. Do not hand-merge `pnpm-lock.yaml`.
- **Database migrations:** keep upstream migrations unchanged. If DevSpace adds its own migration later and the numbers collide, renumber only the unreleased DevSpace migration.
- **Upstream security fixes:** always keep them. If an upstream security fix conflicts with a DevSpace feature, preserve the security fix and adapt the DevSpace feature, or stop and ask the owner.
- **Upstream skills and `AGENTS.md`:** leave upstream-owned skills and instructions as upstream wrote them, apart from reapplying any existing DevSpace hook.

## Release notes on every sync

On every sync, inspect all upstream commits between the old and new base:

```bash
git log --oneline "$OLD_BASE..$NEW_BASE"
git log --oneline --grep='^feat' "$OLD_BASE..$NEW_BASE"
git diff --name-status "$OLD_BASE" "$NEW_BASE" -- apps/server/src/persistence packages/contracts
```

Also check upstream releases at <https://github.com/pingdotgg/t3code/releases> and look for breaking changes, security fixes, protocol changes, and database migrations. Commit subjects alone can miss important changes.

If there are major or notable updates — new features, breaking changes, protocol changes, significant UI changes, security fixes, or migrations — add a summary to `docs/devspace/RELEASE_NOTES.md`, under `[Unreleased]` → **Upstream Highlights**. Include the old and new upstream commit links, describe the user impact in plain language, and note anything that affects DevSpace. Put upgrade or rollback consequences under **Upgrade/Rollback Notes**. Do not edit an already published release.

If the sync contains only minor fixes, do not create a major-update entry; mention the sync range in the PR description. The next release still records its upstream commit.

Then follow the [versioning skill](../versioning/SKILL.md) to choose the next version and update release metadata. Commit the notes and version change with the sync.

## Verification

```bash
export PATH="$PWD/node_modules/.bin:$PATH"

# DevSpace tests and branding tests
(cd apps/server && vp test run src/devspace)
(cd apps/server && vp test run src/devspace/brand.test.ts)

# Related server and desktop tests
(cd apps/server && vp test run src/http.test.ts src/httpCompression.test.ts)
(cd apps/desktop && vp test run src/app/DesktopEnvironment.test.ts)

# Format, lint, and type checks for all DevSpace changes
node_modules/.bin/effect-tsgo vp check $(git diff --name-only --diff-filter=d origin/main...HEAD | while read -r f; do [ -L "$f" ] || printf '%s\n' "$f"; done)

# Server and web builds
(cd apps/server && vp pack)
(cd apps/web && vp build)

# Release manifest
node apps/server/dist/bin.mjs devspace manifest
```

If the HTTP test files were renamed upstream, run the replacement tests for `apps/server/src/http.ts`. Report any failure honestly and do not push a sync with failing checks.
