import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { secretSettingsFields } from "@t3tools/contracts";
import {
  DEFAULT_MELIS_SANDBOX_PROFILES,
  MelisSettings,
  resolveActiveMelisProfile,
  resolveEffectiveMelisPackages,
  splitMelisModelSlug,
} from "./settings.ts";

describe("MelisSettings", () => {
  it("decodes Pi-style multi-provider defaults and three sandbox profiles", () => {
    const decoded = Schema.decodeSync(MelisSettings)({});
    expect(decoded.enabled).toBe(true);
    expect(decoded.binaryPath).toBe("melis");
    expect(decoded.defaultModel).toBe("openai/gpt-4.1-mini");
    expect(decoded.llmProviders.openai?.baseUrl).toBe("https://api.openai.com/v1");
    expect(decoded.llmProviders.openai?.apiKeyEnv).toBe("OPENAI_API_KEY");
    expect(decoded.sandboxProfiles.map((p) => p.id)).toEqual([
      "alpine-offline-code",
      "debian-disposable-data",
      "alpine-allowlist-fetch",
    ]);
  });

  it("marks providerApiKeys as a keyed secret field for ServerSecretStore", () => {
    expect(secretSettingsFields(MelisSettings)).toEqual(["providerApiKeys"]);
  });

  it("splits provider/model slugs preserving nested slashes", () => {
    expect(splitMelisModelSlug("openrouter/anthropic/claude-sonnet-4")).toEqual({
      providerId: "openrouter",
      modelId: "anthropic/claude-sonnet-4",
    });
    expect(splitMelisModelSlug("gpt-4.1-mini")).toEqual({
      providerId: undefined,
      modelId: "gpt-4.1-mini",
    });
  });

  it("resolves effective packages respecting distro groups and hard denylist", () => {
    const alpine = DEFAULT_MELIS_SANDBOX_PROFILES[0]!;
    const pkgs = resolveEffectiveMelisPackages({
      ...alpine,
      extraPkgs: ["python3", "docker", "nmap"],
      deniedPkgs: ["git"],
    });
    expect(pkgs).toContain("python3");
    expect(pkgs).toContain("jq");
    expect(pkgs).not.toContain("git");
    expect(pkgs).not.toContain("docker");
    expect(pkgs).not.toContain("nmap");
  });

  it("resolves active profile by id and falls back safely", () => {
    const settings = Schema.decodeSync(MelisSettings)({});
    expect(resolveActiveMelisProfile(settings, "debian-disposable-data").distro).toBe("debian");
    expect(resolveActiveMelisProfile(settings, "non-existent").id).toBe("alpine-offline-code");
  });
});
