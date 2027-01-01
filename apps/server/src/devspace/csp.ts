import { devspaceEnabled, type Env } from "./config.ts";

const UPSTREAM_SPA_FRAME_HEADERS = {
  "Content-Security-Policy": "frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
} as const;

function extraOrigin(env: Env, name: string): string | undefined {
  const value = env[name]?.trim();
  return value && /^https?:\/\/[^/\s]+$/i.test(value) ? value.replace(/\/+$/, "") : undefined;
}

/** Optional allow-list only. Native-window mode does not frame G3 Code in Dev Box. */
export function frameAncestors(env: Env = process.env): readonly string[] {
  const extra = (env.DEVSPACE_FRAME_ANCESTORS ?? "")
    .split(/[\s,]+/)
    .map((entry) => entry.trim().replace(/\/+$/, ""))
    .filter((entry) => /^https?:\/\/[^/\s]+$/i.test(entry));
  return [
    ...new Set([...extra, extraOrigin(env, "DEVELOPER_ORIGIN"), extraOrigin(env, "ADMIN_ORIGIN")]),
  ].filter((origin): origin is string => origin !== undefined);
}

export function spaFrameHeaders(env: Env = process.env): Record<string, string> {
  if (!devspaceEnabled(env)) return { ...UPSTREAM_SPA_FRAME_HEADERS };
  const ancestors = frameAncestors(env);
  if (ancestors.length === 0) return { ...UPSTREAM_SPA_FRAME_HEADERS };
  return {
    "Content-Security-Policy": `frame-ancestors 'self' ${ancestors.join(" ")}`,
  };
}

export function launcherResponseHeaders(env: Env = process.env): Record<string, string> {
  return {
    ...spaFrameHeaders(env),
    "Cache-Control": "no-store",
  };
}
