import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Cookies from "effect/http/Cookies";
import * as Headers from "effect/http/Headers";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import { requestUrl } from "../requestUrl.ts";
import { BOOTSTRAP_COOKIE_SAMESITE, consumeBootstrapCode, safeBootstrapNext } from "./bootstrap.ts";
import { frameAncestors, launcherResponseHeaders } from "./csp.ts";
import { devspaceEnabled, isRecord, readDevspaceConfig } from "./config.ts";
import {
  consumeHandoffTicket,
  handoffApiUrl,
  rememberHandoff,
  rememberedHandoff,
  ticketFromAuthorization,
  urlCarriesToken,
  hashTicket,
} from "./handoff.ts";
import { canServeUi, healthBody } from "./health.ts";
import { syncDevspaceMcpConfig } from "./mcpConfig.ts";
import { acceptOpen, peekLastOpen } from "./open.ts";
import { PathConfineError } from "./paths.ts";
import { isHandoffTicket } from "./redact.ts";

const json = (status: number, body: unknown) =>
  HttpServerResponse.jsonUnsafe(body, { status, headers: launcherResponseHeaders() });

const healthHandler = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  if (!canServeUi(config)) {
    return json(503, { ok: false, ready: false, appId: "g3-code" });
  }
  return json(200, healthBody());
});

const postMcpRefreshHandler = Effect.gen(function* () {
  const config = readDevspaceConfig();
  if (!config) return json(404, { error: "Not found." });
  const result = yield* Effect.tryPromise({
    try: () => syncDevspaceMcpConfig({ config }),
    catch: () => ({ ok: false as const, error: "Failed to refresh MCP config." }),
  });
  if (!result.ok) {
    return json(502, { ok: false, error: result.error ?? "Failed to refresh MCP config." });
  }
  return json(200, { ok: true, gatewayUrl: result.gatewayUrl });
});

const getOpenHandler = Effect.sync(() => json(200, { open: peekLastOpen() }));

const postOpenHandler = Effect.gen(function* () {
  const config = readDevspaceConfig();
  if (!config) return json(404, { error: "Not found." });
  const request = yield* HttpServerRequest.HttpServerRequest;
  const payload = yield* request.json.pipe(Effect.orElseSucceed(() => undefined));
  if (payload === undefined) {
    return json(400, { error: "Invalid JSON.", code: "invalid_path" });
  }
  const opened = Result.try(() => acceptOpen(config, payload));
  if (Result.isFailure(opened)) {
    const message =
      opened.failure instanceof PathConfineError ? opened.failure.message : "Path is not allowed.";
    return json(400, { error: message, code: "invalid_path" });
  }
  return json(200, { accepted: true });
});

const sessionCookieOptions = (request: HttpServerRequest.HttpServerRequest) => ({
  httpOnly: true,
  path: "/",
  sameSite: BOOTSTRAP_COOKIE_SAMESITE,
  secure: Option.exists(requestUrl(request), (url) => url.protocol === "https:"),
});

const requestOrigin = (request: HttpServerRequest.HttpServerRequest): string | undefined => {
  const origin = request.headers.origin?.trim();
  if (origin) return origin.replace(/\/+$/, "");
  const referer = request.headers.referer?.trim();
  if (!referer) return undefined;
  try {
    return new URL(referer).origin;
  } catch {
    return undefined;
  }
};

const FALLBACK_COOKIE_NAME = "t3_session";

const attachSessionCookie = Effect.fn("devspace.attachSessionCookie")(function* (
  request: HttpServerRequest.HttpServerRequest,
  token: string,
  expiresAt: DateTime.DateTime,
) {
  const sessions = yield* Effect.serviceOption(SessionStore.SessionStore);
  const cookieName = Option.isSome(sessions) ? sessions.value.cookieName : FALLBACK_COOKIE_NAME;
  const cookies = yield* Effect.fromResult(
    Cookies.set(Cookies.empty, cookieName, token, {
      ...sessionCookieOptions(request),
      expires: DateTime.toDate(expiresAt),
    }),
  ).pipe(Effect.orElseSucceed(() => undefined));
  if (cookies) {
    yield* HttpEffect.appendPreResponseHandler((_request, response) =>
      Effect.succeed(HttpServerResponse.mergeCookies(response, cookies)),
    );
  }
});

const parseOptionalJson = (raw: string | null): unknown => {
  if (!raw) return undefined;
  const parsed = Result.try(() => globalThis.JSON.parse(raw) as unknown);
  return Result.isSuccess(parsed) ? parsed.success : undefined;
};

const readBootstrapBody = Effect.fn("devspace.bootstrap.body")(function* (
  request: HttpServerRequest.HttpServerRequest,
) {
  const bearer = ticketFromAuthorization(request.headers.authorization);
  const contentType = request.headers["content-type"] ?? "";
  if (contentType.includes("application/x-www-form-urlencoded")) {
    const text = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
    const params = new URLSearchParams(text);
    const code = (params.get("code") ?? params.get("ticket") ?? "").trim() || bearer;
    const open = parseOptionalJson(params.get("open"));
    return {
      code: code || undefined,
      next: safeBootstrapNext(params.get("next")),
      open,
    };
  }
  const payload = yield* request.json.pipe(Effect.orElseSucceed(() => undefined));
  if (!isRecord(payload)) return { code: bearer || undefined, next: "/", open: undefined };
  const rawCode =
    typeof payload.code === "string" && payload.code.trim()
      ? payload.code.trim()
      : typeof payload.ticket === "string" && payload.ticket.trim()
        ? payload.ticket.trim()
        : (bearer ?? "");
  return {
    code: rawCode || undefined,
    next: safeBootstrapNext(payload.next),
    open: payload.open,
  };
});

const bootstrapGetHandler = Effect.succeed(
  json(405, {
    error: "Use POST /devspace/bootstrap with a code in the body.",
    code: "method_not_allowed",
  }),
);

const bootstrapPostHandler = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = requestUrl(request);
  if (Option.isSome(url) && urlCarriesToken(url.value.searchParams)) {
    return json(400, { error: "token must not appear in the URL" });
  }
  const body = yield* readBootstrapBody(request);
  if (!body.code) {
    return json(400, { error: "code is required.", code: "bootstrap_invalid" });
  }
  const code = body.code;
  const next = body.next;
  const origin = requestOrigin(request);

  const allowedOrigins = frameAncestors();
  const originInAncestors =
    origin !== undefined && allowedOrigins.some((entry) => entry.replace(/\/+$/, "") === origin);
  const minted = consumeBootstrapCode(
    code,
    origin === undefined || originInAncestors ? {} : { origin },
  );
  if (minted.ok) {
    if (body.open !== undefined) {
      const config = readDevspaceConfig();
      if (config) Result.try(() => acceptOpen(config, body.open));
    }
    yield* attachSessionCookie(request, minted.token, DateTime.makeUnsafe(minted.sessionExpiresAt));
    return HttpServerResponse.redirect(next, {
      status: 303,
      headers: launcherResponseHeaders(),
    });
  }

  if (isHandoffTicket(code)) {
    const consumed = yield* Effect.tryPromise({
      try: () => consumeHandoffTicket(code, { apiUrl: handoffApiUrl() }),
      catch: () => ({ ok: false as const, code: "handoff_expired" as const }),
    });
    if (!consumed.ok) {
      return json(401, {
        error:
          consumed.code === "handoff_consumed"
            ? "Handoff ticket already used."
            : "Handoff ticket expired.",
        code: consumed.code,
      });
    }
    const boundOrigin = consumed.identity.origin.replace(/\/+$/, "");
    const serverOrigin = Option.isSome(url) ? url.value.origin : undefined;
    if (origin && origin !== boundOrigin && origin !== serverOrigin && !originInAncestors) {
      return json(403, {
        error: "Bootstrap code is bound to another origin.",
        code: "bootstrap_origin",
      });
    }
    const auth = yield* Effect.serviceOption(EnvironmentAuth.EnvironmentAuth);
    if (Option.isNone(auth)) {
      return json(401, { error: "Handoff ticket expired.", code: "handoff_expired" });
    }
    const issued = yield* auth.value
      .issueSession({
        subject: "devspace-handoff",
        label: "DevSpace handoff",
      })
      .pipe(Effect.orElseSucceed(() => undefined));
    if (!issued) {
      return json(401, { error: "Handoff ticket expired.", code: "handoff_expired" });
    }
    rememberHandoff({
      token: issued.token,
      identity: consumed.identity,
      ticketHash: hashTicket(code),
    });
    if (body.open !== undefined) {
      const config = readDevspaceConfig();
      if (config) Result.try(() => acceptOpen(config, body.open));
    }
    yield* attachSessionCookie(request, issued.token, issued.expiresAt);
    return HttpServerResponse.redirect(next, {
      status: 303,
      headers: launcherResponseHeaders(),
    });
  }

  const status =
    minted.code === "bootstrap_origin" ? 403 : minted.code === "bootstrap_invalid" ? 400 : 401;
  return json(status, {
    error:
      minted.code === "bootstrap_consumed"
        ? "Bootstrap code already used."
        : minted.code === "bootstrap_expired"
          ? "Bootstrap code expired."
          : minted.code === "bootstrap_origin"
            ? "Bootstrap code is bound to another origin."
            : "Bootstrap code is invalid.",
    code: minted.code,
  });
});

const layerHandoffMiddleware = HttpRouter.middleware(
  (httpEffect) =>
    Effect.gen(function* () {
      const request = yield* HttpServerRequest.HttpServerRequest;
      const url = requestUrl(request);
      if (Option.isSome(url) && urlCarriesToken(url.value.searchParams)) {
        return json(400, { error: "token must not appear in the URL" });
      }
      const ticket = ticketFromAuthorization(request.headers.authorization);
      if (!ticket) return yield* httpEffect;

      const cached = rememberedHandoff();
      let token = cached && cached.ticketHash === hashTicket(ticket) ? cached.token : undefined;
      if (!token) {
        const consumed = yield* Effect.tryPromise({
          try: () => consumeHandoffTicket(ticket, { apiUrl: handoffApiUrl() }),
          catch: () => ({ ok: false as const, code: "handoff_expired" as const }),
        });
        if (!consumed.ok) {
          return json(401, {
            error:
              consumed.code === "handoff_consumed"
                ? "Handoff ticket already used."
                : "Handoff ticket expired.",
            code: consumed.code,
          });
        }
        const auth = yield* Effect.serviceOption(EnvironmentAuth.EnvironmentAuth);
        if (Option.isNone(auth)) {
          return json(401, { error: "Handoff ticket expired.", code: "handoff_expired" });
        }
        const issued = yield* auth.value
          .issueSession({
            subject: "devspace-handoff",
            label: "DevSpace handoff",
          })
          .pipe(Effect.orElseSucceed(() => undefined));
        if (!issued) {
          return json(401, { error: "Handoff ticket expired.", code: "handoff_expired" });
        }
        token = issued.token;
        rememberHandoff({ token, identity: consumed.identity, ticketHash: hashTicket(ticket) });
        yield* attachSessionCookie(request, issued.token, issued.expiresAt);
      }

      const headers = Headers.set(request.headers, "authorization", `Bearer ${token}`);
      return yield* httpEffect.pipe(
        Effect.provideService(HttpServerRequest.HttpServerRequest, request.modify({ headers })),
      );
    }),
  { global: true },
);

export const layerDevspaceHttp = Layer.unwrap(
  Effect.sync(() => {
    if (!devspaceEnabled()) return Layer.empty;
    return Layer.mergeAll(
      HttpRouter.add("GET", "/health", healthHandler),
      HttpRouter.add("GET", "/open", getOpenHandler),
      HttpRouter.add("POST", "/open", postOpenHandler),
      HttpRouter.add("GET", "/devspace/bootstrap", bootstrapGetHandler),
      HttpRouter.add("POST", "/devspace/bootstrap", bootstrapPostHandler),
      HttpRouter.add("POST", "/devspace/mcp/refresh", postMcpRefreshHandler),
      layerHandoffMiddleware,
    );
  }),
);
