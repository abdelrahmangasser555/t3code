---
name: versioning
description: Prepare, publish, and roll back DevSpace G3 Code releases using upstream-anchored semantic versions, release notes, and release manifests.
---

# G3 Code versioning and releases

Use this skill for every DevSpace change that should ship, after every upstream sync, and when preparing or rolling back a release.

## Version scheme

G3 Code uses **Upstream-Anchored SemVer**:

```text
version: <upstream-semver>-devspace.<N>
git tag: v<upstream-semver>-devspace.<N>
example: 0.1.18-devspace.1    tag: v0.1.18-devspace.1
```

- `<upstream-semver>` is the `version` in `apps/server/package.json`. The root `package.json` has no version. Keep upstream package versions unchanged.
- `N` is a positive integer starting at 1, stored as `DEVSPACE_REVISION` in `apps/server/src/devspace/release.ts`.
- The first release is `0.1.18-devspace.1`.

| Change                                                                    | Previous release    | Next release        |
| ------------------------------------------------------------------------- | ------------------- | ------------------- |
| DevSpace-only feature, fix, or branding change                            | `0.1.18-devspace.1` | `0.1.18-devspace.2` |
| Upstream sync that brings new commits but keeps the same upstream version | `0.1.18-devspace.2` | `0.1.18-devspace.3` |
| Upstream sync to a new upstream version                                   | `0.1.18-devspace.3` | `0.1.19-devspace.1` |

Rules:

1. Compare against the **last published DevSpace release**, not just the previous commit. Find it with the latest published entry in `docs/devspace/RELEASE_NOTES.md` and the existing tags.
2. If the upstream version increased, reset `N` to `1`. Otherwise increment `N` by one for each new release that changes shipped code or configuration.
3. Accumulate changes under `[Unreleased]`. Bump once per release, not once per commit. If the current version has not been tagged or published yet, keep that version and add the changes to it.
4. Never reuse, move, or delete a published version or tag. Fix a bad release by publishing a new revision.
5. Do not downgrade the upstream version for a normal release. Use the rollback procedure instead.
6. Upstream major, minor, and patch numbers follow [Semantic Versioning](https://semver.org/). A breaking DevSpace change must be called out in the release notes and must increment the relevant contract version below, even though it only increments `N`.

**Ordering:** SemVer treats `0.1.18-devspace.1` as a prerelease of upstream `0.1.18`. Compare DevSpace releases only with other DevSpace releases: compare the upstream numeric version first, then compare `N` numerically (`devspace.10` is newer than `devspace.9`). Do not sort versions as plain strings. Publish a stable-channel DevSpace release as a normal GitHub Release; mark only beta and canary releases as GitHub prereleases.

If upstream adopts a prerelease version such as `0.2.0-nightly.1`, stop and decide how to represent it before releasing. Prefer a stable upstream version. Any change to the format must keep `version`, `tag`, and `--expect-version` consistent.

## Release notes

Maintain [docs/devspace/RELEASE_NOTES.md](../../../docs/devspace/RELEASE_NOTES.md) in [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format, newest first. Write for users and operators, and link upstream changes where useful.

```markdown
## [Unreleased]

### Upstream Highlights

### DevSpace Changes

#### Added

#### Changed

#### Deprecated

#### Removed

#### Fixed

#### Security

### Upgrade/Rollback Notes
```

- **Upstream Highlights:** notable changes brought in by the [sync skill](../sync/SKILL.md), with the upstream commit range.
- **DevSpace Changes:** changes made by DevSpace, grouped under Added, Changed, Deprecated, Removed, Fixed, and Security. Omit empty subsections when publishing.
- **Upgrade/Rollback Notes:** database migrations, configuration or contract changes, compatibility with OS Dev Box and Devsist, and the previous version to roll back to.

When preparing a release, rename `[Unreleased]` to `## [0.1.18-devspace.2] - YYYY-MM-DD` using the date in Africa/Cairo, add a fresh empty `[Unreleased]` section above it, and update the comparison links at the bottom of the file. Do not rewrite published entries; correct mistakes in the next release.

## Prepare a release

1. Start from an up-to-date `origin/devspace` and create a release branch, or include the release preparation in the sync PR.
2. Check existing versions:

   ```bash
   git fetch origin
   git ls-remote --tags origin 'refs/tags/v*-devspace.*'
   node -p "require('./apps/server/package.json').version"
   grep -n "DEVSPACE_REVISION" apps/server/src/devspace/release.ts
   ```

3. Set `DEVSPACE_REVISION` in `apps/server/src/devspace/release.ts` according to the rules above. The `version` and `tag` fields are derived automatically.
4. Review compatibility fields in the same file:
   - `schemaVersion`: release manifest format.
   - `launchContractVersion`: increment if the launch command, flags, or environment contract changes incompatibly.
   - `statusSchemaVersion`: increment if the status file changes incompatibly.
   - `mcpProtocolVersion`: increment if the MCP harness contract changes incompatibly.
   - Keep `appId: "g3-code"`, `releaseAppId: "t3code"`, and `updatesManagedBy: "devspace-admin-releases"` stable. OS Dev Box and Admin Releases use these identifiers. Renaming the app through `DEVSPACE_CODE_APP_NAME` changes only `displayName` and `brandSlug`.
   - If any contract changes, coordinate the matching changes in `abdelrahmangasser555/devspace` and, for MCP changes, `abdelrahmangasser555/openbot` (Devsist). List the required merge order in the PRs.
5. Finalize `docs/devspace/RELEASE_NOTES.md`.
6. Run all verification commands in the [sync skill](../sync/SKILL.md#verification).
7. Open or update the PR into `devspace`. Wait for the owner to merge it before tagging.

## Generate the release manifest

After the release commit is on `origin/devspace`, check out that exact commit and rebuild the server and web app. Generate the manifest outside the repository:

```bash
git fetch origin
git switch devspace
git pull --ff-only origin devspace

UPSTREAM_COMMIT=$(git merge-base HEAD origin/main)
PREVIOUS_VERSION=""   # Set to the previous published version, without "v"; leave empty only for the first release.
CHANNEL=stable        # stable, beta, or canary

(cd apps/server && vp pack)
(cd apps/web && vp build)

DEVSPACE_RELEASE_CHANNEL="$CHANNEL" \
DEVSPACE_UPSTREAM_COMMIT="$UPSTREAM_COMMIT" \
DEVSPACE_PREVIOUS_VERSION="$PREVIOUS_VERSION" \
node apps/server/dist/bin.mjs devspace manifest --output /tmp/g3code-release.json

cat /tmp/g3code-release.json
```

Check that `version`, `tag`, `upstreamVersion`, `devspaceRevision`, and `upstreamCommit` match the release notes. The manifest must not contain tokens or other secrets. Pass the same three environment variables to the deployed server so its status output reports the same metadata.

## Tag and create the GitHub Release

Create tags and GitHub Releases only when the owner has authorized publishing.

```bash
VERSION=$(node -p "require('/tmp/g3code-release.json').version")
TAG="v$VERSION"

git tag -a "$TAG" HEAD -m "G3 Code $VERSION"
git push origin "refs/tags/$TAG"
```

Push only this tag. Do not use `git push --tags`, which can push unrelated upstream tags.

Extract the release's section from `docs/devspace/RELEASE_NOTES.md` into a notes file, then create the GitHub Release in the fork:

```bash
awk -v v="$VERSION" '
  index($0, "## [" v "]") == 1 { found=1; next }
  found && /^## \[/ { exit }
  found && /^\[[^]]+\]: / { exit }
  found { print }
' docs/devspace/RELEASE_NOTES.md > /tmp/g3code-release-notes.md

gh release create "$TAG" /tmp/g3code-release.json \
  --repo abdelrahmangasser555/t3code \
  --verify-tag \
  --title "G3 Code $VERSION" \
  --notes-file /tmp/g3code-release-notes.md
```

For beta or canary, add `--prerelease`. Attach built binaries or record immutable container image digests when those artifacts are distributed. The inherited upstream workflow `.github/workflows/release.yml` only runs its publishing pipeline for `pingdotgg/t3code`, so pushing a DevSpace tag does not publish a fork release automatically.

## Deploy and roll back through Admin Releases

1. Register the release in **Admin → Releases** in `abdelrahmangasser555/devspace` for app `g3-code` (alias `t3code`), with the version, channel, and a summary of the release notes. The API is `POST /v1/admin/apps/:appId/releases` with `version`, `notes`, and `channel`.
2. Record the exact image digest or binary together with the manifest, and keep the previous release's artifacts available for rollback.
3. OS Dev Box waits until the status file reports `idle: true`, backs up the data directory, and runs `t3 devspace stop`.
4. OS Dev Box starts the selected image or binary with `--expect-version <version>`. Startup fails if the installed version differs.
5. Confirm that the status file reports `ready: true` and the expected version.

**Known limitation (2026-12-27):** the current DevSpace API, `apps/api/src/routes/admin-releases.ts`, accepts only plain `MAJOR.MINOR.PATCH` versions when registering a release. Until that API accepts the `-devspace.<N>` suffix, it rejects these versions. Do not strip the suffix or register a different version to work around this, because OS Dev Box must start the exact version in the manifest. Update the DevSpace API in a separate PR first.

To roll back:

1. Wait for idle and stop G3 Code.
2. Select the previous release in Admin → Releases (`POST /v1/admin/apps/:appId/rollback`).
3. If the newer release migrated the database incompatibly, restore the backup taken before the upgrade.
4. Start the previous image or binary with its own `--expect-version`, and verify readiness.
5. Leave all tags and releases in place. Publish any corrective fix as a new, higher DevSpace revision.
