export type HealthBody = {
  readonly ok: true;
  readonly ready: true;
  readonly appId: "g3-code";
  readonly readyAt: number;
};

export function canServeUi(input: {
  readonly staticDir?: string | undefined;
  readonly devUrl?: { readonly origin: string } | undefined;
}): boolean {
  return Boolean(input.staticDir || input.devUrl);
}

export function healthBody(now: number = Date.now()): HealthBody {
  return { ok: true, ready: true, appId: "g3-code", readyAt: now };
}
