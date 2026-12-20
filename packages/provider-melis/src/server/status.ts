import {
  type CustomModelSetting,
  type ModelCapabilities,
  type ServerProviderModel,
  settingsSecretLiteral,
} from "@t3tools/contracts";
import {
  buildServerProvider,
  DEFAULT_TIMEOUT_MS,
  isCommandMissingCause,
  parseCliVersionResult,
  providerModelsFromSettings,
  providerProbeEnvironment,
  spawnAndCollect,
  type ServerProviderDraft,
} from "@t3tools/provider-core/server/snapshotProbe";
import { createModelCapabilities } from "@t3tools/shared/model";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import {
  isLocalBaseUrl,
  readMelisLlmProviders,
  readMelisProviderApiKeys,
  type MelisLlmProviderConfig,
  type MelisSettings,
} from "../settings.ts";
import { resolveMelisBinaryPath, type MelisCapabilitiesReport } from "./rpc.ts";

const EMPTY_MELIS_MODEL_CAPABILITIES: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [],
});

const REASONING_MELIS_MODEL_CAPABILITIES: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [
    {
      id: "thinking",
      label: "Thinking",
      type: "select",
      options: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium", isDefault: true },
        { id: "high", label: "High" },
      ],
    },
  ],
});

const MELIS_PRESENTATION = {
  displayName: "Melis",
  showInteractionModeToggle: false,
  supportedRuntimeModes: ["full-access"],
  reportsContextWindow: true,
} as const;

const decodeUnknownJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

export function resolveMelisProviderApiKey(
  providerId: string,
  provider: MelisLlmProviderConfig,
  settings: Pick<MelisSettings, "providerApiKeys">,
  environment: NodeJS.ProcessEnv,
): string {
  const stored = settingsSecretLiteral(readMelisProviderApiKeys(settings)[providerId]).trim();
  if (stored) return stored;
  const envName = provider.apiKeyEnv?.trim();
  if (envName) {
    return (environment[envName] ?? "").trim();
  }
  return "";
}

function modelsFromConfiguredProviders(
  providers: Readonly<Record<string, MelisLlmProviderConfig>>,
  customModels: ReadonlyArray<CustomModelSetting> | undefined,
  discoveredByProvider: ReadonlyMap<string, ReadonlyArray<ServerProviderModel>> = new Map(),
): ReadonlyArray<ServerProviderModel> {
  const seen = new Set<string>();
  const builtIns: Array<ServerProviderModel> = [];

  for (const [rawId, provider] of Object.entries(providers).toSorted(([a], [b]) => a.localeCompare(b))) {
    const providerId = rawId.trim().toLowerCase();
    if (!providerId) continue;

    for (const m of provider.models) {
      const id = m.id.trim();
      if (!id) continue;
      const slug = `${providerId}/${id}`;
      if (seen.has(slug)) continue;
      seen.add(slug);
      builtIns.push({
        slug,
        name: m.name?.trim() || id,
        subProvider: providerId,
        isCustom: false,
        capabilities: m.reasoning
          ? REASONING_MELIS_MODEL_CAPABILITIES
          : EMPTY_MELIS_MODEL_CAPABILITIES,
      });
    }

    for (const m of discoveredByProvider.get(providerId) ?? []) {
      if (seen.has(m.slug)) continue;
      seen.add(m.slug);
      builtIns.push(m);
    }
  }

  return providerModelsFromSettings(builtIns, customModels ?? [], EMPTY_MELIS_MODEL_CAPABILITIES);
}

export const buildInitialMelisProviderSnapshot = Effect.fn("MelisStatus.initialSnapshot")(
  function* (settings: MelisSettings) {
    const checkedAt = DateTime.formatIso(yield* DateTime.now);
    const providers = readMelisLlmProviders(settings);
    const models = modelsFromConfiguredProviders(providers, settings.customModels);
    return buildServerProvider({
      presentation: MELIS_PRESENTATION,
      enabled: settings.enabled,
      checkedAt,
      models,
      probe: {
        installed: false,
        version: null,
        status: "warning",
        auth: { status: "unknown" },
        ...(settings.enabled ? { message: "Checking Melis harness binary..." } : {}),
      },
    });
  },
);

const runMelisCli = Effect.fn("MelisStatus.runCli")(function* (
  binaryPath: string,
  args: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
) {
  const spawnCmd = yield* resolveSpawnCommand(binaryPath, [...args], { env });
  return yield* spawnAndCollect(
    binaryPath,
    ChildProcess.make(spawnCmd.command, spawnCmd.args, {
      env,
      extendEnv: false,
      shell: spawnCmd.shell,
    }),
  ).pipe(Effect.timeoutOption(Duration.millis(DEFAULT_TIMEOUT_MS)));
});

const fetchProviderModels = Effect.fn("MelisStatus.fetchProviderModels")(function* (
  providerId: string,
  provider: MelisLlmProviderConfig,
  apiKey: string,
) {
  const base = provider.baseUrl.trim().replace(/\/+$/, "");
  if (!base) return [] as ReadonlyArray<ServerProviderModel>;
  const httpClient = yield* HttpClient.HttpClient;
  let req = HttpClientRequest.get(`${base}/models`).pipe(
    HttpClientRequest.setHeader("Accept", "application/json"),
  );
  if (apiKey.trim()) {
    req = HttpClientRequest.setHeader(req, "Authorization", `Bearer ${apiKey.trim()}`);
  }
  for (const [k, v] of Object.entries(provider.headers ?? {})) {
    if (k.trim()) {
      req = HttpClientRequest.setHeader(req, k.trim(), v);
    }
  }
  return yield* httpClient.execute(req).pipe(
    Effect.flatMap((res) =>
      res.status >= 200 && res.status < 300 ? res.json : Effect.succeed(null),
    ),
    Effect.timeoutOption(Duration.seconds(4)),
    Effect.map((opt): ReadonlyArray<ServerProviderModel> => {
      if (opt._tag !== "Some" || opt.value === null || typeof opt.value !== "object") {
        return [];
      }
      const data = (opt.value as { readonly data?: unknown }).data;
      if (!Array.isArray(data)) return [];
      const seen = new Set<string>();
      const models: Array<ServerProviderModel> = [];
      for (const item of data) {
        if (item === null || typeof item !== "object") continue;
        const rawId = (item as { readonly id?: unknown }).id;
        const id = typeof rawId === "string" ? rawId.trim() : "";
        if (!id || seen.has(id)) continue;
        seen.add(id);
        models.push({
          slug: `${providerId}/${id}`,
          name: id,
          subProvider: providerId,
          isCustom: false,
          capabilities: EMPTY_MELIS_MODEL_CAPABILITIES,
        });
        if (models.length >= 25) break;
      }
      return models;
    }),
    Effect.orElseSucceed(() => [] as ReadonlyArray<ServerProviderModel>),
  );
});

export const checkMelisProviderStatus = Effect.fn("MelisStatus.check")(function* (
  settings: MelisSettings,
  environment: NodeJS.ProcessEnv,
  dataDir: string,
): Effect.fn.Return<
  ServerProviderDraft,
  never,
  ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem | Path.Path | HttpClient.HttpClient
> {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const providers = readMelisLlmProviders(settings);
  const fallbackModels = modelsFromConfiguredProviders(providers, settings.customModels);

  if (!settings.enabled) {
    return buildServerProvider({
      presentation: MELIS_PRESENTATION,
      enabled: false,
      checkedAt,
      models: fallbackModels,
      probe: {
        installed: false,
        version: null,
        status: "warning",
        auth: { status: "unknown" },
      },
    });
  }

  const bin = yield* resolveMelisBinaryPath(settings.binaryPath);
  const probeEnv = providerProbeEnvironment(environment);

  const versionResult = yield* runMelisCli(bin, ["version"], probeEnv).pipe(
    Effect.match({
      onFailure: (cause) => ({ ok: false as const, cause }),
      onSuccess: (result) => ({ ok: true as const, result }),
    }),
  );

  if (!versionResult.ok || versionResult.result._tag === "None") {
    const missing = !versionResult.ok && isCommandMissingCause(versionResult.cause);
    return buildServerProvider({
      presentation: MELIS_PRESENTATION,
      enabled: true,
      checkedAt,
      models: fallbackModels,
      probe: {
        installed: false,
        version: null,
        status: "error",
        auth: { status: "unknown" },
        message: missing
          ? `Melis binary "${bin}" was not found. Build tools/melis or set Binary path in Settings.`
          : `Failed to execute Melis binary "${bin}".`,
      },
    });
  }

  const version = parseCliVersionResult(versionResult.result.value);

  let caps: MelisCapabilitiesReport | undefined;
  const capsResult = yield* runMelisCli(bin, ["capabilities", "--data-dir", dataDir], probeEnv).pipe(
    Effect.orElseSucceed(() => ({ _tag: "None" as const })),
  );
  if (capsResult._tag === "Some" && capsResult.value.code === 0) {
    const parsedOpt = decodeUnknownJsonOption(capsResult.value.stdout);
    if (
      parsedOpt._tag === "Some" &&
      parsedOpt.value !== null &&
      typeof parsedOpt.value === "object"
    ) {
      caps = parsedOpt.value as MelisCapabilitiesReport;
    }
  }

  // Also check any providers defined in Pi-compatible models.json on disk via `melis models`.
  let fileAuthCount = 0;
  const fileDiscovered = new Map<string, Array<ServerProviderModel>>();
  const modelsCliArgs = [
    "models",
    "--data-dir",
    dataDir,
    ...(settings.modelsConfigPath.trim() ? ["--models-file", settings.modelsConfigPath.trim()] : []),
  ];
  const modelsCliRes = yield* runMelisCli(bin, modelsCliArgs, probeEnv).pipe(
    Effect.orElseSucceed(() => ({ _tag: "None" as const })),
  );
  if (modelsCliRes._tag === "Some" && modelsCliRes.value.code === 0) {
    const parsedOpt = decodeUnknownJsonOption(modelsCliRes.value.stdout);
    if (parsedOpt._tag === "Some" && parsedOpt.value && typeof parsedOpt.value === "object") {
      const rec = parsedOpt.value as {
        readonly authenticatedProviders?: unknown;
        readonly models?: unknown;
      };
      if (typeof rec.authenticatedProviders === "number") {
        fileAuthCount = rec.authenticatedProviders;
      }
      if (Array.isArray(rec.models)) {
        for (const item of rec.models) {
          if (!item || typeof item !== "object") continue;
          const m = item as {
            readonly slug?: unknown;
            readonly provider?: unknown;
            readonly name?: unknown;
            readonly reasoning?: unknown;
          };
          if (typeof m.slug !== "string" || typeof m.provider !== "string") continue;
          const list = fileDiscovered.get(m.provider) ?? [];
          list.push({
            slug: m.slug,
            name: typeof m.name === "string" && m.name.trim() ? m.name : m.slug,
            subProvider: m.provider,
            isCustom: false,
            capabilities:
              m.reasoning === true
                ? REASONING_MELIS_MODEL_CAPABILITIES
                : EMPTY_MELIS_MODEL_CAPABILITIES,
          });
          fileDiscovered.set(m.provider, list);
        }
      }
    }
  }

  // Discover models for authenticated configured providers in parallel.
  const entries = Object.entries(providers);
  let authenticatedCount = fileAuthCount;
  const discoveredByProvider = new Map<string, ReadonlyArray<ServerProviderModel>>(fileDiscovered);

  const probeJobs = entries.map(([rawId, provider]) =>
    Effect.gen(function* () {
      const providerId = rawId.trim().toLowerCase();
      if (!providerId) return;
      const apiKey = resolveMelisProviderApiKey(providerId, provider, settings, environment);
      const isAuth = apiKey.length > 0 || isLocalBaseUrl(provider.baseUrl);
      if (isAuth) {
        authenticatedCount += 1;
      }
      if (isAuth && provider.discoverModels) {
        const found = yield* fetchProviderModels(providerId, provider, apiKey);
        if (found.length > 0) {
          const existing = discoveredByProvider.get(providerId) ?? [];
          discoveredByProvider.set(providerId, [...existing, ...found]);
        }
      }
    }),
  );
  yield* Effect.all(probeJobs, { concurrency: 4 });

  // Include file-only providers (present in models.json even if not in UI settings)
  const mergedProviders: Record<string, MelisLlmProviderConfig> = { ...providers };
  for (const provId of discoveredByProvider.keys()) {
    if (!Object.hasOwn(mergedProviders, provId)) {
      mergedProviders[provId] = {
        baseUrl: "",
        api: "openai-completions",
        discoverModels: false,
        models: [],
      };
    }
  }

  const models = modelsFromConfiguredProviders(
    mergedProviders,
    settings.customModels,
    discoveredByProvider,
  );
  const hasAuth = authenticatedCount > 0;

  const notes: Array<string> = [];
  if (!hasAuth) {
    notes.push(
      "Configure an LLM provider API key below (or set OPENAI_API_KEY / models.json).",
    );
  }
  if (caps) {
    const available = caps.availableBackends ?? [];
    if (available.length === 0) {
      notes.push(
        caps.notes?.[0] ?? `No strict sandbox backend detected on ${caps.os}/${caps.arch}.`,
      );
    } else {
      notes.push(`Sandbox backend: ${caps.recommendedBackend} (${caps.os}/${caps.arch})`);
    }
  }

  return buildServerProvider({
    presentation: MELIS_PRESENTATION,
    enabled: true,
    checkedAt,
    models,
    probe: {
      installed: true,
      version,
      status: hasAuth ? "ready" : "warning",
      auth: {
        status: hasAuth ? "authenticated" : "unauthenticated",
        type: "multi-provider",
      },
      ...(notes.length > 0 ? { message: notes.join(" ") } : {}),
    },
  });
});
