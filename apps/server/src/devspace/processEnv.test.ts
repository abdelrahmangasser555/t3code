import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  applyDevspaceRuntimeEnv,
  DEVSPACE_V8_EXEC_ARGV,
  lazyProviderInit,
  lazyProviderInitStarted,
  markLazyProviderInit,
  processHasDevspaceV8Flags,
  resetLazyProviderInit,
  waitForLazyProviderInit,
} from "./processEnv.ts";

afterEach(() => {
  resetLazyProviderInit();
  delete process.env.T3CODE_DEVSPACE;
  delete process.env.G3CODE_DEVSPACE;
  delete process.env.T3CODE_DEVSPACE_EAGER_PROVIDERS;
});

describe("DevSpace process env", () => {
  it("drops Vite, bootstrap, and debug tooling when DevSpace is on", () => {
    const env: Record<string, string | undefined> = {
      T3CODE_DEVSPACE: "1",
      VITE_DEV_SERVER_URL: "http://127.0.0.1:5733",
      NODE_DEBUG: "module",
      NODE_INSPECT: "1",
    };
    applyDevspaceRuntimeEnv(env);
    expect(env.VITE_DEV_SERVER_URL).toBeUndefined();
    expect(env.NODE_DEBUG).toBeUndefined();
    expect(env.NODE_INSPECT).toBeUndefined();
    expect(env.NODE_ENV).toBe("production");
    expect(env.T3CODE_NO_BROWSER).toBe("1");
    expect(env.T3CODE_AUTO_BOOTSTRAP_PROJECT_FROM_CWD).toBe("false");
    expect(env.T3CODE_LOG_WS_EVENTS).toBe("false");
  });

  it("does not touch env when DevSpace is off", () => {
    const env: Record<string, string | undefined> = {
      VITE_DEV_SERVER_URL: "http://127.0.0.1:5733",
    };
    applyDevspaceRuntimeEnv(env);
    expect(env.VITE_DEV_SERVER_URL).toBe("http://127.0.0.1:5733");
    expect(env.NODE_ENV).toBeUndefined();
  });

  it("detects the recommended V8 flags on execArgv or NODE_OPTIONS", () => {
    expect(processHasDevspaceV8Flags([], "")).toBe(false);
    expect(processHasDevspaceV8Flags(DEVSPACE_V8_EXEC_ARGV, "")).toBe(true);
    expect(processHasDevspaceV8Flags([], "--max-old-space-size=384 --max-semi-space-size=8")).toBe(
      true,
    );
  });

  it("defers provider init until the first session marks it", async () => {
    process.env.T3CODE_DEVSPACE = "1";
    expect(lazyProviderInit()).toBe(true);
    expect(lazyProviderInitStarted()).toBe(false);
    let released = false;
    const waiting = waitForLazyProviderInit().then(() => {
      released = true;
    });
    await Promise.resolve();
    expect(released).toBe(false);
    markLazyProviderInit();
    await waiting;
    expect(released).toBe(true);
    expect(lazyProviderInitStarted()).toBe(true);
  });

  it("probes providers immediately when T3CODE_DEVSPACE_EAGER_PROVIDERS=1", async () => {
    process.env.T3CODE_DEVSPACE = "1";
    process.env.T3CODE_DEVSPACE_EAGER_PROVIDERS = "1";
    expect(lazyProviderInit()).toBe(false);
    await waitForLazyProviderInit();
  });
});
