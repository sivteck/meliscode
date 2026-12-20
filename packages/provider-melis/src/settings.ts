// Shared with the client settings UI and modals; keep schema code browser-safe.
import {
  CustomModelSetting,
  makeBinaryPathSetting,
  makeProviderSettingsSchema,
  SettingsSecretValue,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const MelisDistro = Schema.Literals(["alpine", "debian"]);
export type MelisDistro = typeof MelisDistro.Type;

export const MelisBackend = Schema.Literals([
  "auto",
  "apple-container",
  "warm-overlay",
  "cold-bwrap",
  "nsjail",
  "none",
]);
export type MelisBackend = typeof MelisBackend.Type;

export const MelisWorkspaceMode = Schema.Literals(["project", "project-ro", "disposable"]);
export type MelisWorkspaceMode = typeof MelisWorkspaceMode.Type;

export const MelisNetworkMode = Schema.Literals(["off", "allowlist", "host"]);
export type MelisNetworkMode = typeof MelisNetworkMode.Type;

export const MelisPkgMode = Schema.Literals(["curated", "allowlist", "disabled"]);
export type MelisPkgMode = typeof MelisPkgMode.Type;

export const MelisLifecycle = Schema.Literals(["idle-5m", "idle-15m", "per-turn", "manual"]);
export type MelisLifecycle = typeof MelisLifecycle.Type;

export const MelisPkgTiming = Schema.Literals(["on-demand", "preinstall"]);
export type MelisPkgTiming = typeof MelisPkgTiming.Type;

export const MelisSeccompMode = Schema.Literals(["unotify", "static-bpf"]);
export type MelisSeccompMode = typeof MelisSeccompMode.Type;

export const MelisExtraMount = Schema.Struct({
  source: Schema.String,
  target: Schema.String,
  readOnly: Schema.Boolean,
});
export type MelisExtraMount = typeof MelisExtraMount.Type;

export const MelisEnvEntry = Schema.Struct({
  key: Schema.String,
  value: Schema.String,
});
export type MelisEnvEntry = typeof MelisEnvEntry.Type;

// Pi-compatible LLM provider & model definitions (mirrors ~/.pi/agent/models.json)
export const MelisLlmApiType = Schema.Literals(["openai-completions"]);
export type MelisLlmApiType = typeof MelisLlmApiType.Type;

export const MelisLlmModelSpec = Schema.Struct({
  id: Schema.String,
  name: Schema.optionalKey(Schema.String),
  reasoning: Schema.optionalKey(Schema.Boolean),
  contextWindow: Schema.optionalKey(Schema.Number),
  maxTokens: Schema.optionalKey(Schema.Number),
});
export type MelisLlmModelSpec = typeof MelisLlmModelSpec.Type;

export const MelisLlmProviderConfig = Schema.Struct({
  name: Schema.optionalKey(Schema.String),
  baseUrl: Schema.String,
  api: MelisLlmApiType.pipe(Schema.withDecodingDefault(Effect.succeed("openai-completions" as const))),
  /** Optional host environment variable name (e.g. OPENAI_API_KEY), matching Pi's models.json convention. */
  apiKeyEnv: Schema.optionalKey(Schema.String),
  headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  discoverModels: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  models: Schema.Array(MelisLlmModelSpec).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});
export type MelisLlmProviderConfig = typeof MelisLlmProviderConfig.Type;

export interface MelisLlmProviderPreset {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly config: MelisLlmProviderConfig;
}

export const MELIS_LLM_PROVIDER_PRESETS: ReadonlyArray<MelisLlmProviderPreset> = [
  {
    id: "openai",
    label: "OpenAI",
    description: "Official OpenAI API (GPT-4.1, o4-mini)",
    config: {
      name: "OpenAI",
      baseUrl: "https://api.openai.com/v1",
      api: "openai-completions",
      apiKeyEnv: "OPENAI_API_KEY",
      discoverModels: true,
      models: [
        { id: "gpt-4.1", name: "GPT-4.1", reasoning: false, contextWindow: 1_047_576, maxTokens: 32_768 },
        { id: "gpt-4.1-mini", name: "GPT-4.1 mini", reasoning: false, contextWindow: 1_047_576, maxTokens: 32_768 },
        { id: "o4-mini", name: "o4-mini", reasoning: true, contextWindow: 200_000, maxTokens: 100_000 },
      ],
    },
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    description: "Unified OpenAI-compatible gateway to Claude, Gemini, GPT, DeepSeek & more",
    config: {
      name: "OpenRouter",
      baseUrl: "https://openrouter.ai/api/v1",
      api: "openai-completions",
      apiKeyEnv: "OPENROUTER_API_KEY",
      discoverModels: true,
      models: [
        { id: "anthropic/claude-sonnet-4", name: "Claude Sonnet 4", reasoning: true, contextWindow: 200_000 },
        { id: "google/gemini-2.5-pro", name: "Gemini 2.5 Pro", reasoning: true, contextWindow: 1_000_000 },
        { id: "openai/gpt-4.1", name: "GPT-4.1", reasoning: false, contextWindow: 1_047_576 },
      ],
    },
  },
  {
    id: "ollama",
    label: "Ollama (Local)",
    description: "Local Ollama server at localhost:11434/v1 (no API key needed)",
    config: {
      name: "Ollama",
      baseUrl: "http://localhost:11434/v1",
      api: "openai-completions",
      discoverModels: true,
      models: [
        { id: "qwen2.5-coder:32b", name: "Qwen 2.5 Coder 32B", reasoning: false, contextWindow: 32_768 },
      ],
    },
  },
  {
    id: "lmstudio",
    label: "LM Studio (Local)",
    description: "Local LM Studio server at localhost:1234/v1",
    config: {
      name: "LM Studio",
      baseUrl: "http://localhost:1234/v1",
      api: "openai-completions",
      discoverModels: true,
      models: [],
    },
  },
  {
    id: "groq",
    label: "Groq",
    description: "Ultra-fast inference via api.groq.com",
    config: {
      name: "Groq",
      baseUrl: "https://api.groq.com/openai/v1",
      api: "openai-completions",
      apiKeyEnv: "GROQ_API_KEY",
      discoverModels: true,
      models: [
        { id: "llama-3.3-70b-versatile", name: "Llama 3.3 70B", reasoning: false, contextWindow: 131_072 },
      ],
    },
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    description: "DeepSeek Chat & Reasoner API",
    config: {
      name: "DeepSeek",
      baseUrl: "https://api.deepseek.com/v1",
      api: "openai-completions",
      apiKeyEnv: "DEEPSEEK_API_KEY",
      discoverModels: true,
      models: [
        { id: "deepseek-chat", name: "DeepSeek Chat", reasoning: false, contextWindow: 65_536 },
        { id: "deepseek-reasoner", name: "DeepSeek Reasoner", reasoning: true, contextWindow: 65_536 },
      ],
    },
  },
];

export const DEFAULT_MELIS_LLM_PROVIDERS: Readonly<Record<string, MelisLlmProviderConfig>> = {
  openai: MELIS_LLM_PROVIDER_PRESETS[0]!.config,
};

export const MelisSandboxProfile = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  distro: MelisDistro,
  backend: MelisBackend,
  image: Schema.optionalKey(Schema.String),
  strict: Schema.Boolean,
  readOnlyRootfs: Schema.Boolean,
  dropUid: Schema.Boolean,
  workspaceMode: MelisWorkspaceMode,
  maskProjectSecrets: Schema.Boolean,
  lifecycle: MelisLifecycle,
  outputDir: Schema.String,
  maxArtifactsTotalMB: Schema.Number,
  maxArtifactFileMB: Schema.Number,
  extraMounts: Schema.optionalKey(Schema.Array(MelisExtraMount)),
  netMode: MelisNetworkMode,
  domains: Schema.Array(Schema.String),
  allowedMethods: Schema.Array(Schema.String),
  allowedPorts: Schema.Array(Schema.Number),
  netMaxRequests: Schema.Number,
  netMaxResponseMB: Schema.Number,
  netGrantTTLMin: Schema.Number,
  pkgMode: MelisPkgMode,
  pkgTiming: MelisPkgTiming,
  groups: Schema.Array(Schema.String),
  extraPkgs: Schema.Array(Schema.String),
  deniedPkgs: Schema.Array(Schema.String),
  mirrorUrl: Schema.optionalKey(Schema.String),
  maxUpperMB: Schema.Number,
  memoryMB: Schema.Number,
  cpus: Schema.Number,
  maxPids: Schema.Number,
  timeoutSec: Schema.Number,
  maxFileSizeMB: Schema.Number,
  tmpfsMB: Schema.Number,
  nofile: Schema.Number,
  maxOutputKB: Schema.Number,
  maxTurns: Schema.Number,
  seccompMode: MelisSeccompMode,
  extraEnv: Schema.optionalKey(Schema.Array(MelisEnvEntry)),
});
export type MelisSandboxProfile = typeof MelisSandboxProfile.Type;

export const MELIS_HARD_DENIED_PKGS: ReadonlyArray<string> = [
  "sudo",
  "doas",
  "openssh",
  "openssh-server",
  "systemd",
  "systemd-sysv",
  "docker",
  "docker.io",
  "podman",
  "nmap",
  "tcpdump",
  "netcat-openbsd",
  "netcat-traditional",
  "ncat",
  "socat",
  "strace",
  "gdb",
  "iptables",
  "nftables",
  "ufw",
  "kmod",
];

export const MELIS_CURATED_PACKAGE_GROUPS: Record<MelisDistro, Record<string, ReadonlyArray<string>>> = {
  alpine: {
    "dev-core": ["git", "curl", "ca-certificates", "make", "patch", "diffutils", "unzip", "bash"],
    text: ["jq", "ripgrep", "fd", "tree", "gawk", "sed", "less", "file"],
    python: ["python3", "py3-pip", "py3-yaml", "py3-requests", "py3-matplotlib"],
    node: ["nodejs", "npm"],
    "pdf-ocr": ["poppler-utils", "qpdf", "tesseract-ocr", "ghostscript"],
    data: ["sqlite", "py3-numpy", "py3-pandas", "py3-pillow"],
  },
  debian: {
    "dev-core": ["git", "curl", "ca-certificates", "make", "patch", "diffutils", "unzip", "xz-utils"],
    text: ["jq", "ripgrep", "fd-find", "tree", "gawk", "sed", "less", "file"],
    python: ["python3", "python3-minimal", "python3-venv", "python3-yaml", "python3-requests", "python3-matplotlib"],
    node: ["nodejs", "npm"],
    "pdf-ocr": ["poppler-utils", "qpdf", "tesseract-ocr", "ghostscript", "pandoc"],
    data: ["sqlite3", "python3-numpy", "python3-pandas", "python3-openpyxl", "python3-pil"],
  },
};

export const DEFAULT_MELIS_SANDBOX_PROFILES: ReadonlyArray<MelisSandboxProfile> = [
  {
    id: "alpine-offline-code",
    name: "Alpine · Offline Code",
    description: "Default lean coding sandbox with zero network access.",
    distro: "alpine",
    backend: "auto",
    strict: true,
    readOnlyRootfs: false,
    dropUid: true,
    workspaceMode: "project",
    maskProjectSecrets: true,
    lifecycle: "idle-5m",
    outputDir: "/workspace/outputs",
    maxArtifactsTotalMB: 50,
    maxArtifactFileMB: 12,
    netMode: "off",
    domains: [],
    allowedMethods: ["GET", "HEAD"],
    allowedPorts: [80, 443],
    netMaxRequests: 60,
    netMaxResponseMB: 10,
    netGrantTTLMin: 15,
    pkgMode: "curated",
    pkgTiming: "on-demand",
    groups: ["dev-core", "text", "node"],
    extraPkgs: [],
    deniedPkgs: [],
    maxUpperMB: 512,
    memoryMB: 2048,
    cpus: 2,
    maxPids: 128,
    timeoutSec: 120,
    maxFileSizeMB: 256,
    tmpfsMB: 256,
    nofile: 1024,
    maxOutputKB: 256,
    maxTurns: 32,
    seccompMode: "unotify",
  },
  {
    id: "debian-disposable-data",
    name: "Debian · Disposable Data",
    description: "Isolated throwaway Debian container for CSV/PDF/chart jobs.",
    distro: "debian",
    backend: "auto",
    strict: true,
    readOnlyRootfs: false,
    dropUid: true,
    workspaceMode: "disposable",
    maskProjectSecrets: true,
    lifecycle: "idle-5m",
    outputDir: "/workspace/outputs",
    maxArtifactsTotalMB: 50,
    maxArtifactFileMB: 16,
    netMode: "off",
    domains: [],
    allowedMethods: ["GET", "HEAD"],
    allowedPorts: [443],
    netMaxRequests: 60,
    netMaxResponseMB: 10,
    netGrantTTLMin: 15,
    pkgMode: "curated",
    pkgTiming: "on-demand",
    groups: ["dev-core", "text", "python", "data", "pdf-ocr"],
    extraPkgs: [],
    deniedPkgs: [],
    maxUpperMB: 768,
    memoryMB: 4096,
    cpus: 4,
    maxPids: 256,
    timeoutSec: 180,
    maxFileSizeMB: 512,
    tmpfsMB: 512,
    nofile: 1024,
    maxOutputKB: 256,
    maxTurns: 32,
    seccompMode: "unotify",
  },
  {
    id: "alpine-allowlist-fetch",
    name: "Alpine · Allowlist Fetch",
    description: "Disposable sandbox with strict domain-allowlist egress proxy.",
    distro: "alpine",
    backend: "auto",
    strict: true,
    readOnlyRootfs: true,
    dropUid: true,
    workspaceMode: "disposable",
    maskProjectSecrets: true,
    lifecycle: "per-turn",
    outputDir: "/workspace/outputs",
    maxArtifactsTotalMB: 25,
    maxArtifactFileMB: 10,
    netMode: "allowlist",
    domains: ["api.github.com", "registry.npmjs.org", "*.pypi.org"],
    allowedMethods: ["GET", "HEAD"],
    allowedPorts: [443],
    netMaxRequests: 40,
    netMaxResponseMB: 5,
    netGrantTTLMin: 10,
    pkgMode: "disabled",
    pkgTiming: "on-demand",
    groups: [],
    extraPkgs: [],
    deniedPkgs: [],
    maxUpperMB: 256,
    memoryMB: 1024,
    cpus: 2,
    maxPids: 64,
    timeoutSec: 90,
    maxFileSizeMB: 128,
    tmpfsMB: 128,
    nofile: 512,
    maxOutputKB: 128,
    maxTurns: 24,
    seccompMode: "unotify",
  },
];

export function resolveEffectiveMelisPackages(profile: MelisSandboxProfile): ReadonlyArray<string> {
  if (profile.pkgMode === "disabled") return [];
  const denied = new Set([
    ...MELIS_HARD_DENIED_PKGS,
    ...profile.deniedPkgs.map((p) => p.trim().toLowerCase()).filter(Boolean),
  ]);
  const allowed = new Set<string>();
  if (profile.pkgMode === "curated") {
    const groups = MELIS_CURATED_PACKAGE_GROUPS[profile.distro];
    for (const groupId of profile.groups) {
      for (const pkg of groups[groupId] ?? []) {
        if (!denied.has(pkg)) allowed.add(pkg);
      }
    }
  }
  for (const pkg of profile.extraPkgs) {
    const norm = pkg.trim().toLowerCase();
    if (norm && !denied.has(norm)) allowed.add(norm);
  }
  return Array.from(allowed).toSorted();
}

export const MelisSettings = makeProviderSettingsSchema(
  {
    enabled: Schema.Boolean.pipe(
      Schema.withDecodingDefault(Effect.succeed(true)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    binaryPath: makeBinaryPathSetting("melis").pipe(
      Schema.annotateKey({
        title: "Binary path",
        description: "Path to the melis Go harness binary (auto-detected if bundled or in PATH).",
        providerSettingsForm: { placeholder: "melis", clearWhenEmpty: "omit" },
      }),
    ),
    modelsConfigPath: Schema.String.pipe(
      Schema.withDecodingDefault(Effect.succeed("")),
      Schema.annotateKey({
        title: "Models config path",
        description:
          "Optional path to a Pi-compatible models.json file (defaults to <melis-data>/models.json). Merged with LLM providers configured below.",
        providerSettingsForm: {
          placeholder: "~/.meliscode/melis/models.json",
          clearWhenEmpty: "omit",
        },
      }),
    ),
    defaultModel: Schema.String.pipe(
      Schema.withDecodingDefault(Effect.succeed("openai/gpt-4.1-mini")),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    llmProviders: Schema.Record(Schema.String, MelisLlmProviderConfig).pipe(
      Schema.withDecodingDefault(Effect.succeed(DEFAULT_MELIS_LLM_PROVIDERS)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    // Per-provider API keys stored encrypted in MelisCode's ServerSecretStore (keyed by provider ID).
    // Never exposed inside the sandbox.
    providerApiKeys: Schema.Record(Schema.String, SettingsSecretValue).pipe(
      Schema.withDecodingDefault(Effect.succeed({})),
      Schema.annotateKey({
        settingsSecret: true,
        settingsSecretReference: true,
        providerSettingsForm: { hidden: true },
      }),
    ),
    defaultProfileId: Schema.String.pipe(
      Schema.withDecodingDefault(Effect.succeed("alpine-offline-code")),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    sandboxProfiles: Schema.Array(MelisSandboxProfile).pipe(
      Schema.withDecodingDefault(Effect.succeed(DEFAULT_MELIS_SANDBOX_PROFILES)),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
    customModels: Schema.Array(CustomModelSetting).pipe(
      Schema.withDecodingDefault(Effect.succeed([])),
      Schema.annotateKey({ providerSettingsForm: { hidden: true } }),
    ),
  },
  {
    order: ["binaryPath", "modelsConfigPath"],
  },
);
export type MelisSettings = typeof MelisSettings.Type;

export function readMelisProfiles(
  settings: Pick<MelisSettings, "sandboxProfiles"> | unknown,
): ReadonlyArray<MelisSandboxProfile> {
  if (settings !== null && typeof settings === "object" && "sandboxProfiles" in settings) {
    const raw = (settings as { readonly sandboxProfiles?: unknown }).sandboxProfiles;
    if (Array.isArray(raw) && raw.length > 0) {
      return raw as ReadonlyArray<MelisSandboxProfile>;
    }
  }
  return DEFAULT_MELIS_SANDBOX_PROFILES;
}

export function readMelisLlmProviders(
  settings: Pick<MelisSettings, "llmProviders"> | unknown,
): Readonly<Record<string, MelisLlmProviderConfig>> {
  if (settings !== null && typeof settings === "object" && "llmProviders" in settings) {
    const raw = (settings as { readonly llmProviders?: unknown }).llmProviders;
    if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
      return raw as Readonly<Record<string, MelisLlmProviderConfig>>;
    }
  }
  return DEFAULT_MELIS_LLM_PROVIDERS;
}

export function readMelisProviderApiKeys(
  settings: Pick<MelisSettings, "providerApiKeys"> | unknown,
): Readonly<Record<string, SettingsSecretValue>> {
  if (settings !== null && typeof settings === "object" && "providerApiKeys" in settings) {
    const raw = (settings as { readonly providerApiKeys?: unknown }).providerApiKeys;
    if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
      return raw as Readonly<Record<string, SettingsSecretValue>>;
    }
  }
  return {};
}

export function resolveActiveMelisProfile(
  settings: Pick<MelisSettings, "defaultProfileId" | "sandboxProfiles">,
  requestedProfileId?: string,
): MelisSandboxProfile {
  const profiles = readMelisProfiles(settings);
  const targetId = requestedProfileId?.trim() || settings.defaultProfileId?.trim();
  return profiles.find((p) => p.id === targetId) ?? profiles[0] ?? DEFAULT_MELIS_SANDBOX_PROFILES[0]!;
}

export function isLocalBaseUrl(baseUrl: string): boolean {
  const low = baseUrl.trim().toLowerCase();
  return (
    low.includes("://localhost") ||
    low.includes("://127.0.0.1") ||
    low.includes("://[::1]")
  );
}

export function splitMelisModelSlug(slug: string): {
  readonly providerId: string | undefined;
  readonly modelId: string;
} {
  const trimmed = slug.trim();
  const slash = trimmed.indexOf("/");
  if (slash > 0 && slash < trimmed.length - 1) {
    return {
      providerId: trimmed.slice(0, slash).trim().toLowerCase(),
      modelId: trimmed.slice(slash + 1).trim(),
    };
  }
  return { providerId: undefined, modelId: trimmed };
}

/** Formats a Melis LLM provider config into Pi's exact models.json provider object. */
export function toPiModelsJsonProvider(
  config: MelisLlmProviderConfig,
): Record<string, unknown> {
  return {
    baseUrl: config.baseUrl,
    api: config.api,
    ...(config.apiKeyEnv ? { apiKey: config.apiKeyEnv } : {}),
    ...(config.headers && Object.keys(config.headers).length > 0 ? { headers: config.headers } : {}),
    models: config.models.map((m) => ({
      id: m.id,
      ...(m.name ? { name: m.name } : {}),
      ...(m.reasoning !== undefined ? { reasoning: m.reasoning } : {}),
      ...(m.contextWindow !== undefined ? { contextWindow: m.contextWindow } : {}),
      ...(m.maxTokens !== undefined ? { maxTokens: m.maxTokens } : {}),
    })),
  };
}
