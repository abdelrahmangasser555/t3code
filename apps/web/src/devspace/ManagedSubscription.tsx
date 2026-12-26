import { T, useGT } from "gt-react";

import type { ManagedPolicySummary } from "@t3tools/contracts/managedPolicy";

export function devspaceSubscription(
  policy: ManagedPolicySummary | undefined,
  instanceId: string,
): "managed" | "disabled" | null {
  if (
    policy?.organization !== "DevSpace" ||
    !policy.lockedSettings.includes("providerInstances.devspace-claude") ||
    !policy.lockedSettings.includes("providerInstances.devspace-codex")
  ) {
    return null;
  }
  if (instanceId === "devspace-claude" || instanceId === "devspace-codex") return "managed";
  if (policy.lockedSettings.includes("providerInstances." + instanceId)) return "disabled";
  return null;
}

export function ManagedSubscription({ state }: { readonly state: "managed" | "disabled" }) {
  const gt = useGT();
  return (
    <section className="rounded-xl border border-border p-4" aria-label={gt`DevSpace subscription`}>
      <h3 className="text-sm font-medium">
        {state === "managed" ? <T>DevSpace default subscription</T> : <T>Disabled by DevSpace</T>}
      </h3>
      <p className="mt-1 text-sm text-muted-foreground">
        {state === "managed" ? (
          <T>
            This subscription is managed by DevSpace. Its credentials and connection settings cannot
            be viewed or changed here.
          </T>
        ) : (
          <T>Use the DevSpace default subscription in this environment.</T>
        )}
      </p>
    </section>
  );
}
