const SECRET = /(?:dsh_|dsp_)[A-Za-z0-9_-]+/g;

export function isHandoffTicket(value: string): boolean {
  return /^dsh_[A-Za-z0-9_-]+$/.test(value);
}

export function redactSecrets(text: string, extra: readonly string[] = []): string {
  let result = text;
  for (const token of extra) {
    if (token) result = result.replaceAll(token, "[redacted]");
  }
  return result.replace(SECRET, "[redacted]");
}

function redactUnknown(value: unknown, extra: readonly string[] = []): unknown {
  if (typeof value === "string") return redactSecrets(value, extra);
  if (Array.isArray(value)) return value.map((entry) => redactUnknown(entry, extra));
  return value;
}

let consoleRedactionInstalled = false;

export function installConsoleRedaction(extra: () => readonly string[] = () => []): void {
  if (consoleRedactionInstalled) return;
  consoleRedactionInstalled = true;
  for (const method of ["log", "info", "warn", "error", "debug"] as const) {
    const original = console[method];
    console[method] = (...args: unknown[]) => {
      const tokens = extra();
      original.apply(
        console,
        args.map((arg) => redactUnknown(arg, tokens)),
      );
    };
  }
}
