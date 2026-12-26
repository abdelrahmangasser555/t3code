// oxlint-disable-next-line effecttsgo/node-builtin-import -- Node runs the TypeScript sources directly, before the server runtime exists.
import * as NodeFS from "node:fs";
import {
  escapeBrandHtml,
  getDevspaceBrand,
  replaceUpstreamBrand,
} from "@t3tools/shared/devspaceBrand";

declare const __T3CODE_SERVER_ASSETS__: Record<string, string> | undefined;

// The CLI and single executable have no source tree. vp pack embeds the same files.
const assets =
  typeof __T3CODE_SERVER_ASSETS__ === "undefined" ? undefined : __T3CODE_SERVER_ASSETS__;

export function rawAsset(path: `${string}.raw.${"html" | "js" | "mjs" | "cjs"}`) {
  const text = assets ? assets[path] : NodeFS.readFileSync(new URL(path, import.meta.url), "utf8");
  if (text === undefined) throw new Error("Missing bundled server asset: " + path);
  const brand = getDevspaceBrand();
  if (brand === null) return text;
  if (path.endsWith(".html")) return replaceUpstreamBrand(text, escapeBrandHtml(brand.name));
  return replaceUpstreamBrand(text, brand.name);
}
