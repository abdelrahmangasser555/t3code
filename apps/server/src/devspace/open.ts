import type { DevspaceConfig } from "./config.ts";
import { isRecord } from "./config.ts";
import { confineWorkspacePath, PathConfineError, type OpenKind } from "./paths.ts";

export type OpenTarget =
  | { readonly kind: OpenKind; readonly path: string; readonly absolute: string }
  | { readonly kind: "chat"; readonly chatId: string };

let lastOpen: OpenTarget | null = null;

export function resetLastOpen(): void {
  lastOpen = null;
}

export function peekLastOpen(): OpenTarget | null {
  return lastOpen;
}

function parseOpenPayload(
  config: Pick<DevspaceConfig, "workspacesDir">,
  payload: unknown,
): OpenTarget {
  if (!isRecord(payload)) throw new PathConfineError("open payload is required.");
  const kind = payload.kind;
  if (kind === "chat") {
    const chatId = typeof payload.chatId === "string" ? payload.chatId.trim() : "";
    if (!chatId) throw new PathConfineError("chatId is required.");
    throw new PathConfineError("Chat deep links are for Devsist.");
  }
  if (kind !== "folder" && kind !== "file" && kind !== "project") {
    throw new PathConfineError("kind must be folder, file, or project.");
  }
  const path = typeof payload.path === "string" ? payload.path : "";
  const confined = confineWorkspacePath(config, path, kind);
  return { kind, path: confined.virtual, absolute: confined.absolute };
}

export function acceptOpen(
  config: Pick<DevspaceConfig, "workspacesDir">,
  payload: unknown,
): OpenTarget {
  const target = parseOpenPayload(config, payload);
  lastOpen = target;
  return target;
}
