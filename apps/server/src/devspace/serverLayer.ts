import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { devspaceEnabled, readDevspaceConfig, rememberDevspaceBaseDir } from "./config.ts";
import { startDevspaceRuntime } from "./runtime.ts";
import { devspaceAppName } from "@t3tools/shared/devspaceBrand";

class DevspaceStartupError extends Schema.TaggedError<DevspaceStartupError>()(
  "DevspaceStartupError",
  { message: Schema.String },
) {}

export const startDevspaceServer = Effect.fn("Devspace.start")(function* (input: {
  readonly host: string;
  readonly port: number;
  readonly baseDir: string;
}) {
  if (!devspaceEnabled()) return;
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: async () => {
        rememberDevspaceBaseDir(input.baseDir);
        const config = readDevspaceConfig();
        if (!config) return async () => {};
        return startDevspaceRuntime({
          config,
          origin: "http://" + input.host + ":" + input.port,
          serverPort: input.port,
          issue: async () => {
            const issued = await runPromise(
              auth.issueMcpClientSession({
                label: "DevSpace " + devspaceAppName() + " harness",
                access: config.mcpAccess,
                peerLink: false,
                client: { deviceType: "bot" },
              }),
            );
            return {
              token: issued.token,
              expiresAt: DateTime.toEpochMillis(issued.expiresAt),
              revoke: async () => {
                await runPromise(auth.revokeSession(issued.sessionId));
              },
            };
          },
        });
      },
      catch: (cause) =>
        new DevspaceStartupError({
          message: cause instanceof Error ? cause.message : "DevSpace failed to start.",
        }),
    }).pipe(Effect.orDie),
    (stop) => Effect.promise(stop),
  );
});
