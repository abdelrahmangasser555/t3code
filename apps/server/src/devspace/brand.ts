import {
  DEVSPACE_BRAND_ICON_PATH,
  devspaceBrandIcon,
  getDevspaceBrand,
  renderDevspaceHtml,
} from "@t3tools/shared/devspaceBrand";

export function isDevspaceBrandAsset(relativePath: string, isHtml: boolean): boolean {
  return (
    getDevspaceBrand() !== null &&
    (isHtml ||
      relativePath === "manifest.webmanifest" ||
      relativePath === DEVSPACE_BRAND_ICON_PATH ||
      /^(?:favicon(?:-\d+x\d+)?\.(?:ico|png)|apple-touch-icon\.png|icon-(?:192x192|512x512)\.png)$/.test(
        relativePath,
      ))
  );
}

export function renderDevspaceAsset(
  relativePath: string,
  source: Uint8Array,
  isHtml: boolean,
): { readonly bytes: Uint8Array; readonly contentType: string | undefined } {
  const brand = getDevspaceBrand();
  if (brand === null) return { bytes: source, contentType: undefined };
  const encode = (text: string) => new TextEncoder().encode(text);
  if (isHtml) {
    return {
      bytes: encode(renderDevspaceHtml(new TextDecoder().decode(source), brand)),
      contentType: "text/html; charset=utf-8",
    };
  }
  if (relativePath === "manifest.webmanifest") {
    const manifest = JSON.parse(new TextDecoder().decode(source)) as Record<string, unknown>;
    return {
      bytes: encode(
        JSON.stringify({
          ...manifest,
          name: brand.name,
          short_name: brand.name,
          icons: [
            {
              src: "/" + DEVSPACE_BRAND_ICON_PATH,
              sizes: "any",
              type: "image/svg+xml",
            },
          ],
        }),
      ),
      contentType: "application/manifest+json",
    };
  }
  return { bytes: encode(devspaceBrandIcon(brand.name)), contentType: "image/svg+xml" };
}

export { DEVSPACE_BRAND_ICON_PATH };
