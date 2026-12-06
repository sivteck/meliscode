export const BRAND_ASSET_PATHS = {
  productionIconComposerProject: "assets/prod/app-icon.icon",
  productionMacIconPng: "assets/prod/meliscode-macos-1024.png",
  // MelisCode ships a macOS desktop app only; other platforms reuse the macOS artwork.
  productionLinuxIconPng: "assets/prod/meliscode-macos-1024.png",
  productionWindowsIconIco: "assets/prod/meliscode-macos-1024.png",
  productionWebFaviconIco: "assets/prod/meliscode-web-favicon.ico",
  productionWebFavicon16Png: "assets/prod/meliscode-web-favicon-16x16.png",
  productionWebFavicon32Png: "assets/prod/meliscode-web-favicon-32x32.png",
  productionWebAppleTouchIconPng: "assets/prod/meliscode-web-apple-touch-180.png",
  productionWebIcon192Png: "assets/prod/meliscode-web-icon-192x192.png",
  productionWebIcon512Png: "assets/prod/meliscode-web-icon-512x512.png",
} as const;

export type WebAssetBrand = "production";

export interface IconOverride {
  readonly sourceRelativePath: string;
  readonly targetRelativePath: string;
}

const WEB_ICON_TARGETS = [
  ["productionWebFaviconIco", "favicon.ico"],
  ["productionWebFavicon16Png", "favicon-16x16.png"],
  ["productionWebFavicon32Png", "favicon-32x32.png"],
  ["productionWebAppleTouchIconPng", "apple-touch-icon.png"],
  ["productionWebIcon192Png", "icon-192x192.png"],
  ["productionWebIcon512Png", "icon-512x512.png"],
] as const;

export function resolveWebIconOverrides(
  _brand: WebAssetBrand,
  targetDirectory: string,
): ReadonlyArray<IconOverride> {
  return WEB_ICON_TARGETS.map(([assetKey, targetFilename]) => ({
    sourceRelativePath: BRAND_ASSET_PATHS[assetKey],
    targetRelativePath: `${targetDirectory}/${targetFilename}`,
  }));
}

export const DEVELOPMENT_ICON_OVERRIDES = resolveWebIconOverrides("production", "dist/client");
