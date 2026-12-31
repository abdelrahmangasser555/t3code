import { isHandoffTicket } from "./redact.ts";

export type BrainEventInput = {
  readonly apiUrl: string;
  readonly token: string;
  readonly body: string;
  readonly project?: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly idempotencyKey: string;
};

type FetchLike = (
  input: string,
  init: { method: string; headers: Record<string, string>; body: string },
) => Promise<{ ok: boolean }>;

export async function postBrainEvent(
  input: BrainEventInput,
  fetchImpl: FetchLike = fetch,
): Promise<void> {
  if (!input.token || isHandoffTicket(input.token) || !input.apiUrl) return;
  try {
    await fetchImpl(`${input.apiUrl.replace(/\/+$/, "")}/v1/brain/events`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${input.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        kind: "g3_session",
        source: "system",
        body: input.body,
        ...(input.project ? { project: input.project } : {}),
        metadata: input.metadata ?? {},
        idempotencyKey: input.idempotencyKey,
      }),
    });
  } catch {
    // Brain writes must not fail the launcher session.
  }
}
