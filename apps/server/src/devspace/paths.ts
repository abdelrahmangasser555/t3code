import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { VIRTUAL_WORKSPACES, type DevspaceConfig } from "./config.ts";
import { isInside } from "./harness.ts";

export type OpenKind = "folder" | "file" | "project";

export class PathConfineError extends Error {
  readonly code = "invalid_path";
}

function real(path: string): string | undefined {
  try {
    return NodeFS.realpathSync(path);
  } catch {
    return undefined;
  }
}

export function confineWorkspacePath(
  config: Pick<DevspaceConfig, "workspacesDir">,
  raw: string,
  kind: OpenKind = "folder",
): { readonly virtual: string; readonly absolute: string } {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new PathConfineError("path is required.");
  }
  if (raw.includes("\0") || raw.includes("\\")) {
    throw new PathConfineError("Path is not allowed.");
  }
  const trimmed = raw.trim();
  const underVirtual =
    trimmed === VIRTUAL_WORKSPACES || trimmed.startsWith(VIRTUAL_WORKSPACES + "/");
  const underRoot =
    trimmed === config.workspacesDir || trimmed.startsWith(config.workspacesDir + NodePath.sep);
  if (trimmed.startsWith("/") && !underVirtual && !underRoot) {
    throw new PathConfineError("Path must stay inside /workspaces.");
  }
  const virtualInput = underVirtual
    ? trimmed
    : underRoot
      ? VIRTUAL_WORKSPACES + trimmed.slice(config.workspacesDir.length).replaceAll("\\", "/")
      : VIRTUAL_WORKSPACES + "/" + trimmed.replace(/^\/+/, "");
  const rel = virtualInput.slice(VIRTUAL_WORKSPACES.length).replace(/^\/+/, "");
  const parts = rel.split("/").filter(Boolean);
  if (parts.some((part) => part === ".." || part === ".")) {
    throw new PathConfineError("Path must stay inside /workspaces.");
  }
  const root = real(config.workspacesDir) ?? NodePath.resolve(config.workspacesDir);
  const absolute = NodePath.resolve(root, ...parts);
  if (!isInside(root, absolute)) {
    throw new PathConfineError("Path must stay inside /workspaces.");
  }
  const existing = real(absolute);
  if (existing && !isInside(root, existing)) {
    throw new PathConfineError("Path must stay inside /workspaces.");
  }
  if (existing) {
    const stat = NodeFS.statSync(existing);
    if (kind === "file" && !stat.isFile()) {
      throw new PathConfineError("Path must be a file.");
    }
    if ((kind === "folder" || kind === "project") && !stat.isDirectory()) {
      throw new PathConfineError("Path must be a folder.");
    }
  }
  const safeVirtual = parts.length
    ? `${VIRTUAL_WORKSPACES}/${parts.join("/")}`
    : VIRTUAL_WORKSPACES;
  return { virtual: safeVirtual, absolute: existing ?? absolute };
}
