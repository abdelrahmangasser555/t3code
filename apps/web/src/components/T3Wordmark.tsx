import type { SVGProps } from "react";

import { getDevspaceBrand } from "@t3tools/shared/devspaceBrand";

import { T3_WORDMARK_PATH } from "./t3WordmarkPath";

export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  const brand = getDevspaceBrand();
  if (brand !== null) {
    const length = Math.max(1, Array.from(brand.name).length);
    const width = Math.max(56, length * 34);
    return (
      <svg
        {...props}
        aria-label={props["aria-label"] === undefined ? undefined : brand.name}
        viewBox={"0 0 " + width + " 57"}
        xmlns="http://www.w3.org/2000/svg"
      >
        <text
          x="0"
          y="46"
          fill="currentColor"
          fontFamily="inherit"
          fontSize="52"
          fontWeight="700"
          textLength={width}
          lengthAdjust="spacingAndGlyphs"
        >
          {brand.name}
        </text>
      </svg>
    );
  }
  return (
    <svg {...props} viewBox="15.5309 37 94.3941 56.96" xmlns="http://www.w3.org/2000/svg">
      <path d={T3_WORDMARK_PATH} fill="currentColor" />
    </svg>
  );
}
