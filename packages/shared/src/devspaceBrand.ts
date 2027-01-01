// Change this one line to rename the DevSpace coding app.
// DEVSPACE_CODE_APP_NAME overrides it at runtime without rebuilding.
export const DEVSPACE_CODE_APP_NAME = "G3 Code";

const DEVSPACE_BRAND_META = "devspace-code-app";

// Stable integration identifier used by OS Dev Box and the assistant.
export const DEVSPACE_CODE_APP_ID = "g3-code";

type Env = Readonly<Record<string, string | undefined>>;

export interface DevspaceBrand {
  readonly name: string;
  readonly slug: string;
}

interface RuntimeGlobals {
  readonly process?: { readonly env?: Env };
  readonly document?: {
    querySelector(selector: string): { getAttribute(name: string): string | null } | null;
  };
  readonly window?: {
    readonly desktopBridge?: {
      getAppBranding?(): { readonly baseName: string; readonly devspace?: boolean } | null;
    };
  };
}

export function makeDevspaceBrand(name: string): DevspaceBrand {
  const clean = name.trim() || DEVSPACE_CODE_APP_NAME;
  const slug =
    clean
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || DEVSPACE_CODE_APP_ID;
  return { name: clean, slug };
}

export function resolveDevspaceBrand(env: Env, force = false): DevspaceBrand | null {
  if (!force && env.T3CODE_DEVSPACE !== "1" && env.G3CODE_DEVSPACE !== "1") return null;
  return makeDevspaceBrand(env.DEVSPACE_CODE_APP_NAME?.trim() || DEVSPACE_CODE_APP_NAME);
}

let browserBrand: DevspaceBrand | null | undefined;

export function getDevspaceBrand(): DevspaceBrand | null {
  const runtime = globalThis as RuntimeGlobals;
  if (runtime.window !== undefined && runtime.document !== undefined) {
    if (browserBrand === undefined) {
      const meta = runtime.document.querySelector('meta[name="' + DEVSPACE_BRAND_META + '"]');
      if (meta !== null) {
        browserBrand = makeDevspaceBrand(meta.getAttribute("content") ?? "");
      } else {
        const desktop = runtime.window.desktopBridge?.getAppBranding?.();
        browserBrand = desktop?.devspace === true ? makeDevspaceBrand(desktop.baseName) : null;
      }
    }
    return browserBrand;
  }
  const env = runtime.process?.env;
  return env === undefined ? null : resolveDevspaceBrand(env);
}

/** The configured DevSpace name, for code that only runs as part of the DevSpace overlay. */
export function devspaceAppName(): string {
  return (getDevspaceBrand() ?? resolveDevspaceBrand({}, true)!).name;
}

export function escapeBrandHtml(value: string): string {
  return value.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );
}

// Protocol prefixes and embedded system scripts must keep their original identifiers.
function isDevspaceBrandIdentifier(text: string): boolean {
  return text === "T3 Code · " || text.includes("Namespace T3");
}

const BRAND_PATTERN = /T3(?:([ -])(Code|Connect|Chat))?(?![A-Za-z0-9_])/g;

export function hasUpstreamBrand(text: string): boolean {
  return text.includes("T3") && replaceUpstreamBrand(text, "\u0000") !== text;
}

export function replaceUpstreamBrand(text: string, name: string): string {
  if (!text.includes("T3") || isDevspaceBrandIdentifier(text)) return text;
  return text.replace(
    BRAND_PATTERN,
    (match: string, _separator: string | undefined, suffix: string | undefined, offset: number) => {
      const previous = offset > 0 ? text.charAt(offset - 1) : "";
      if (/[A-Za-z0-9_]/.test(previous)) return match;
      // T3 Chat is a separate product.
      if (suffix === "Chat") return match;
      if (suffix === "Code") return name;
      if (suffix === "Connect") return name + " Connect";
      return name;
    },
  );
}

function isHtml(text: string): boolean {
  return /<\/?(?:a|abbr|b|body|br|button|code|div|em|h[1-6]|head|html|i|img|li|link|meta|p|pre|script|span|strong|style|title|ul|Description|DisplayName|displayName)(?:\s[^>]*)?\/?>/i.test(
    text,
  );
}

export function brandText<T>(value: T): T {
  if (typeof value !== "string") return value;
  const brand = getDevspaceBrand();
  if (brand === null || !value.includes("T3")) return value;
  return replaceUpstreamBrand(value, isHtml(value) ? escapeBrandHtml(brand.name) : brand.name) as T;
}

export function devspaceBrandIcon(name: string): string {
  const words = name.trim().split(/\s+/);
  const first = words[0] ?? name;
  const letters = Array.from(first);
  const mark =
    letters.length <= 2
      ? first
      : words.length > 1
        ? letters[0]! + Array.from(words[1]!)[0]!
        : letters.slice(0, 2).join("");
  const size = Array.from(mark).length > 1 ? 30 : 40;
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">' +
    '<rect width="64" height="64" rx="14" fill="#18181b"/>' +
    '<text x="32" y="33" text-anchor="middle" dominant-baseline="central" ' +
    'font-family="Arial, sans-serif" font-size="' +
    size +
    '" font-weight="700" fill="#ffffff">' +
    escapeBrandHtml(mark.toUpperCase()) +
    "</text></svg>"
  );
}

export function devspaceBrandIconUrl(name: string): string {
  return "data:image/svg+xml," + encodeURIComponent(devspaceBrandIcon(name));
}

export const DEVSPACE_BRAND_ICON_PATH = "devspace-brand-icon.svg";

export function renderDevspaceHtml(html: string, brand: DevspaceBrand): string {
  const name = escapeBrandHtml(brand.name);
  const rewritten = replaceUpstreamBrand(html, name)
    // oxlint-disable-next-line t3code/no-em-dash-copy -- canonical DevSpace window title contract
    .replace(/<title>[^<]*<\/title>/i, () => "<title>" + name + " — DevSpace</title>")
    .replace(/<link\b[^>]*\brel="(?:icon|shortcut icon|apple-touch-icon)"[^>]*>/gi, "")
    .replace(
      /(<img\b[^>]*\bid="boot-shell-logo"[^>]*\bsrc=")[^"]*(")/i,
      (_match, before: string, after: string) => before + "/" + DEVSPACE_BRAND_ICON_PATH + after,
    );
  const head =
    '<meta name="' +
    DEVSPACE_BRAND_META +
    '" content="' +
    name +
    '"><link rel="icon" type="image/svg+xml" href="/' +
    DEVSPACE_BRAND_ICON_PATH +
    '">';
  return rewritten.replace(/<head(?:\s[^>]*)?>/i, (match) => match + head);
}
