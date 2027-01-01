import * as Schema from "effect/Schema";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { bootstrapCodeFilePath, mintBootstrapCode, writeBootstrapCodeFile } from "./bootstrap.ts";
import { postBrainEvent } from "./brain.ts";
import { devspaceEnabled, readDevspaceConfig, rememberDevspaceBaseDir } from "./config.ts";
import {
  clearHandoffEnv,
  consumeHandoffTicket,
  hashTicket,
  readHandoffTicket,
  rememberHandoff,
} from "./handoff.ts";
import { currentDevspaceMcpConfig, syncDevspaceMcpConfig } from "./mcpConfig.ts";
import { installConsoleRedaction, isHandoffTicket } from "./redact.ts";
import { nativeWindowHint } from "./window.ts";
import { startDevspaceRuntime } from "./runtime.ts";
import { devspaceAppName } from "@t3tools/shared/devspaceBrand";

class DevspaceStartupError extends Schema.TaggedError<DevspaceStartupError>()(
  "DevspaceStartupError",
  { message: Schema.String },
) {}

function brainToken(config: { readonly token: string }): string {
  return config.token && !isHandoffTicket(config.token) ? config.token : "";
}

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
        const origin = "http://" + input.host + ":" + input.port;
        const ticket = readHandoffTicket();
        let boundOrigins = [origin];
        let identity = {
          userId: "devspace",
          appId: "g3-code",
          sessionId: "",
          origin,
          env: {} as Record<string, string>,
        };
        if (ticket) {
          const consumed = await consumeHandoffTicket(ticket, { apiUrl: config.apiUrl });
          if (!consumed.ok) {
            throw new Error(
              consumed.code === "handoff_consumed"
                ? "Handoff ticket already used."
                : "Handoff ticket expired.",
            );
          }
          identity = consumed.identity;
          boundOrigins = [...new Set([origin, consumed.identity.origin])];
          clearHandoffEnv();
        }
        const issued = await runPromise(
          auth.issueSession({
            subject: "devspace-handoff",
            label: "DevSpace handoff",
          }),
        );
        const sessionId = identity.sessionId || issued.sessionId;
        rememberHandoff({
          token: issued.token,
          identity: { ...identity, sessionId },
          ticketHash: ticket ? hashTicket(ticket) : "",
        });
        const bootstrapCode = mintBootstrapCode({
          origins: boundOrigins,
          token: issued.token,
          sessionExpiresAt: DateTime.toEpochMillis(issued.expiresAt),
        });
        writeBootstrapCodeFile(bootstrapCodeFilePath(config), bootstrapCode);
        const mcpSync = await syncDevspaceMcpConfig({
          config,
          apiUrl: config.apiUrl,
          token: identity.env.DEVSPACE_TOKEN || config.token,
        });
        installConsoleRedaction(() => [
          config.token,
          config.mcpToken,
          mcpSync.token ?? "",
          currentDevspaceMcpConfig()?.token ?? "",
          readHandoffTicket(),
          bootstrapCode,
        ]);
        process.stderr.write(nativeWindowHint(origin) + "\n");
        const token = brainToken(config);
        const startKey = `${sessionId || "g3"}:start`;
        await postBrainEvent({
          apiUrl: config.apiUrl,
          token,
          body: `${devspaceAppName()} session start.`,
          metadata: { appId: "g3-code", sessionId, phase: "start" },
          idempotencyKey: startKey,
        });
        const stopRuntime = await startDevspaceRuntime({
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
        return async () => {
          await postBrainEvent({
            apiUrl: config.apiUrl,
            token,
            body: `${devspaceAppName()} session stop.`,
            metadata: { appId: "g3-code", sessionId, phase: "stop" },
            idempotencyKey: `${sessionId || "g3"}:stop`,
          });
          await postBrainEvent({
            apiUrl: config.apiUrl,
            token,
            body: `${devspaceAppName()} session ended.`,
            metadata: { appId: "g3-code", sessionId, phase: "summary" },
            idempotencyKey: `${sessionId || "g3"}:summary`,
          });
          await stopRuntime();
        };
      },
      catch: (cause) =>
        new DevspaceStartupError({
          message: cause instanceof Error ? cause.message : "DevSpace failed to start.",
        }),
    }).pipe(Effect.orDie),
    (stop) => Effect.promise(stop),
  );
});
