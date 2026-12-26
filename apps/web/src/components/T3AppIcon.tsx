// The production icon, as GitHub shows the T3 Code app, whatever this build's channel.
import { devspaceBrandIconUrl, getDevspaceBrand } from "@t3tools/shared/devspaceBrand";

import appIconUrl from "../../../../assets/prod/t3-black-web-apple-touch-180.png";

export function T3AppIcon(props: { readonly className?: string }) {
  const brand = getDevspaceBrand();
  return (
    <img
      src={brand === null ? appIconUrl : devspaceBrandIconUrl(brand.name)}
      alt=""
      className={props.className}
    />
  );
}
