import * as NodeFS from "node:fs";

import packageJson from "../../package.json" with { type: "json" };
import { isRecord } from "./config.ts";
import { DEVSPACE_CODE_APP_ID, resolveDevspaceBrand } from "@t3tools/shared/devspaceBrand";

export const DEVSPACE_REVISION = 1;

export function releaseMetadata(env: NodeJS.ProcessEnv = process.env) {
  const channel = env.DEVSPACE_RELEASE_CHANNEL?.trim() || "stable";
  if (channel !== "stable" && channel !== "beta" && channel !== "canary") {
    throw new Error("DEVSPACE_RELEASE_CHANNEL must be stable, beta, or canary.");
  }
  const upstreamVersion = packageJson.version;
  const version = upstreamVersion + "-devspace." + DEVSPACE_REVISION;
  const brand = resolveDevspaceBrand(env, true)!;
  return {
    schemaVersion: 1,
    appId: DEVSPACE_CODE_APP_ID,
    displayName: brand.name,
    brandSlug: brand.slug,
    releaseAppId: "t3code",
    version,
    tag: "v" + version,
    upstreamVersion,
    upstreamCommit: env.DEVSPACE_UPSTREAM_COMMIT?.trim() || null,
    devspaceRevision: DEVSPACE_REVISION,
    channel,
    previousVersion: env.DEVSPACE_PREVIOUS_VERSION?.trim() || null,
    launchContractVersion: 1,
    statusSchemaVersion: 1,
    mcpProtocolVersion: 1,
    updatesManagedBy: "devspace-admin-releases",
  };
}

export function processStartId(pid: number): string | null {
  if (!NodeFS.existsSync("/proc/self/stat")) return null;
  try {
    const stat = NodeFS.readFileSync("/proc/" + pid + "/stat", "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return fields[19] ?? null;
  } catch {
    return null;
  }
}

export function readStatus(path: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(NodeFS.readFileSync(path, "utf8"));
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

export function statusIsLive(status: Record<string, unknown> | null): boolean {
  if (!status || status.running !== true) return false;
  const pid = status.pid;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "EPERM")) return false;
  }
  if (typeof status.processStartId === "string") {
    const current = processStartId(pid);
    if (current !== null && current !== status.processStartId) return false;
  }
  return true;
}
