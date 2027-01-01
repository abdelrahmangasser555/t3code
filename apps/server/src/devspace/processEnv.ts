import type { Env } from "./config.ts";
import { devspaceEnabled } from "./config.ts";

/** Caps the isolate so ~30 users fit on a 32 GB node; must be passed at process start. */
export const DEVSPACE_V8_EXEC_ARGV = [
  "--max-old-space-size=384",
  "--max-semi-space-size=8",
] as const;

export function processHasDevspaceV8Flags(
  execArgv: ReadonlyArray<string> = process.execArgv,
  nodeOptions: string = process.env.NODE_OPTIONS ?? "",
): boolean {
  const joined = `${execArgv.join(" ")} ${nodeOptions}`;
  return joined.includes("max-old-space-size") && joined.includes("max-semi-space-size");
}

export function lazyProviderInit(env: Env = process.env): boolean {
  return devspaceEnabled(env) && env.T3CODE_DEVSPACE_EAGER_PROVIDERS !== "1";
}

/** Drop Vite, source-map tooling, and eager project bootstrap. V8 flags cannot be applied after start. */
export function applyDevspaceRuntimeEnv(
  env: { [key: string]: string | undefined } = process.env,
): void {
  if (!devspaceEnabled(env)) return;
  delete env.VITE_DEV_SERVER_URL;
  delete env.NODE_DEBUG;
  delete env.NODE_INSPECT;
  delete env.NODE_INSPECT_PUBLISH_UID;
  if (!env.NODE_ENV?.trim()) env.NODE_ENV = "production";
  if (!env.T3CODE_NO_BROWSER?.trim()) env.T3CODE_NO_BROWSER = "1";
  if (!env.T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD?.trim()) {
    env.T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD = "false";
  }
  if (!env.T3CODE_LOG_WS_EVENTS?.trim()) env.T3CODE_LOG_WS_EVENTS = "false";
}

let providerInitMarked = false;
const providerInitWaiters: Array<() => void> = [];

export function markLazyProviderInit(): void {
  if (providerInitMarked) return;
  providerInitMarked = true;
  for (const resume of providerInitWaiters.splice(0)) resume();
}

export function resetLazyProviderInit(): void {
  providerInitMarked = false;
  providerInitWaiters.length = 0;
}

export function lazyProviderInitStarted(): boolean {
  return providerInitMarked;
}

export async function waitForLazyProviderInit(): Promise<void> {
  if (!lazyProviderInit() || providerInitMarked) return;
  await new Promise<void>((resolve) => {
    if (providerInitMarked) {
      resolve();
      return;
    }
    providerInitWaiters.push(resolve);
  });
}
