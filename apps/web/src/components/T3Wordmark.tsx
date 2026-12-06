import type { ComponentPropsWithoutRef } from "react";

import appIconUrl from "../../../../assets/prod/meliscode-web-apple-touch-180.png";

export function T3Wordmark({ className, alt = "", ...props }: ComponentPropsWithoutRef<"img">) {
  return <img src={appIconUrl} alt={alt} className={className} {...props} />;
}
