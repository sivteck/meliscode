import { describe, expect, it } from "vite-plus/test";

import { resolveWebLocaleSelection } from "./locales";

describe("resolveWebLocaleSelection", () => {
  it.each([
    ["system", ["zh-TW", "en-GB"]],
    ["system", ["fr-FR"]],
    ["de", ["en-US"]],
  ] as const)("%s with browser languages %j resolves to English", (language, browserLocales) => {
    expect(resolveWebLocaleSelection(language, browserLocales).catalogLocale).toBe("en");
  });

  it("system follows the desktop OS languages over the pinned browser list", () => {
    expect(
      resolveWebLocaleSelection("system", ["en-US", "fr-FR"], ["fr-FR"]).catalogLocale,
    ).toBe("en");
  });
});
