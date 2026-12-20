import { useState } from "react";
import {
  KeyRoundIcon,
  PlusIcon,
  ServerIcon,
  Settings2Icon,
  Trash2Icon,
} from "lucide-react";
import {
  isLocalBaseUrl,
  MELIS_LLM_PROVIDER_PRESETS,
  readMelisLlmProviders,
  readMelisProviderApiKeys,
  type MelisLlmProviderConfig,
} from "@t3tools/provider-melis/settings";
import { isSecretReference, type ProviderInstanceConfig } from "@t3tools/contracts";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { MelisLlmProviderModal } from "./MelisLlmProviderModal";

export function MelisLlmProvidersSection({
  instance,
  readOnly,
  onUpdate,
}: {
  readonly instance: ProviderInstanceConfig;
  readonly readOnly: boolean;
  readonly onUpdate: (next: ProviderInstanceConfig) => Promise<boolean>;
}) {
  const providers = readMelisLlmProviders(instance.config);
  const apiKeys = readMelisProviderApiKeys(instance.config);
  const providerEntries = Object.entries(providers).toSorted(([a], [b]) => a.localeCompare(b));

  const [editing, setEditing] = useState<{
    readonly providerId: string;
    readonly config: MelisLlmProviderConfig;
    readonly apiKey: string;
    readonly isNew: boolean;
  } | null>(null);

  const persist = (
    nextProviders: Readonly<Record<string, MelisLlmProviderConfig>>,
    nextApiKeys: Readonly<Record<string, unknown>>,
  ) => {
    const currentConfig =
      instance.config !== null &&
      typeof instance.config === "object" &&
      !Array.isArray(instance.config)
        ? (instance.config as Record<string, unknown>)
        : {};
    void onUpdate({
      ...instance,
      config: {
        ...currentConfig,
        llmProviders: nextProviders,
        providerApiKeys: nextApiKeys,
      },
    });
  };

  const handleSave = (input: {
    readonly providerId: string;
    readonly config: MelisLlmProviderConfig;
    readonly apiKey: string;
  }) => {
    const nextProviders = {
      ...providers,
      [input.providerId]: input.config,
    };
    const nextApiKeys: Record<string, unknown> = { ...apiKeys };
    if (input.apiKey.trim()) {
      nextApiKeys[input.providerId] = input.apiKey.trim();
    } else {
      delete nextApiKeys[input.providerId];
    }
    persist(nextProviders, nextApiKeys);
  };

  const handleDelete = (providerId: string) => {
    const nextProviders = { ...providers };
    delete nextProviders[providerId];
    const nextApiKeys: Record<string, unknown> = { ...apiKeys };
    delete nextApiKeys[providerId];
    persist(nextProviders, nextApiKeys);
  };

  const handleAddNew = () => {
    const fallbackPreset =
      MELIS_LLM_PROVIDER_PRESETS.find((p) => !Object.hasOwn(providers, p.id)) ??
      MELIS_LLM_PROVIDER_PRESETS[1]!;
    let id = fallbackPreset.id;
    let suffix = 2;
    while (Object.hasOwn(providers, id)) {
      id = `${fallbackPreset.id}-${suffix++}`;
    }
    setEditing({
      providerId: id,
      config: fallbackPreset.config,
      apiKey: "",
      isNew: true,
    });
  };

  return (
    <div className="space-y-3 rounded-xl border border-border/80 bg-muted/20 p-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <ServerIcon className="size-3.5 text-primary" />
            LLM Providers (Pi-compatible Catalog)
          </div>
          <p className="text-[11px] text-muted-foreground">
            Configure multiple OpenAI-compatible endpoints (OpenAI, OpenRouter, Ollama, custom). Models are grouped as{" "}
            <code className="font-mono">provider/model</code> in the model picker; API keys stay on the host.
          </p>
        </div>
        {!readOnly && (
          <Button type="button" size="xs" variant="outline" onClick={handleAddNew}>
            <PlusIcon className="size-3.5" />
            Add Provider
          </Button>
        )}
      </div>

      <div className="space-y-2">
        {providerEntries.length === 0 ? (
          <div className="rounded-lg border border-dashed border-border p-3 text-xs text-muted-foreground">
            No LLM providers configured in Settings. Add one above or place a Pi-compatible{" "}
            <code className="font-mono">models.json</code> in your Melis data directory.
          </div>
        ) : (
          providerEntries.map(([id, cfg]) => {
            const rawKey = apiKeys[id];
            const hasStoredKey =
              (typeof rawKey === "string" && rawKey.trim().length > 0) ||
              isSecretReference(rawKey);
            const isLocal = isLocalBaseUrl(cfg.baseUrl);
            const authLabel = hasStoredKey
              ? "API key saved"
              : isLocal
                ? "Local endpoint"
                : cfg.apiKeyEnv
                  ? `Env: ${cfg.apiKeyEnv}`
                  : "No key set";

            return (
              <div
                key={id}
                className="flex flex-col gap-2 rounded-lg border border-border/70 bg-background/80 p-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-semibold text-foreground">
                      {cfg.name || id}
                    </span>
                    <Badge variant="outline" className="h-4 px-1.5 font-mono text-[10px]">
                      {id}/
                    </Badge>
                    <Badge
                      variant={hasStoredKey || isLocal ? "secondary" : "outline"}
                      className="h-4 gap-1 px-1.5 text-[10px]"
                    >
                      <KeyRoundIcon className="size-2.5" />
                      {authLabel}
                    </Badge>
                    <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
                      {cfg.models.length} declared
                      {cfg.discoverModels ? " + /models" : ""}
                    </Badge>
                  </div>
                  <div className="truncate font-mono text-[11px] text-muted-foreground">
                    {cfg.baseUrl}
                  </div>
                </div>

                {!readOnly && (
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() =>
                        setEditing({
                          providerId: id,
                          config: cfg,
                          apiKey: typeof rawKey === "string" ? rawKey : "",
                          isNew: false,
                        })
                      }
                    >
                      <Settings2Icon className="size-3.5" />
                      Configure
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      title="Remove provider"
                      onClick={() => handleDelete(id)}
                    >
                      <Trash2Icon className="size-3.5 text-muted-foreground hover:text-destructive" />
                    </Button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {editing && (
        <MelisLlmProviderModal
          key={`${editing.providerId}:${editing.isNew ? "new" : "edit"}`}
          open
          initialProviderId={editing.providerId}
          initialConfig={editing.config}
          initialApiKey={editing.apiKey}
          existingIds={new Set(Object.keys(providers))}
          isNew={editing.isNew}
          onOpenChange={(open) => {
            if (!open) setEditing(null);
          }}
          onSave={handleSave}
        />
      )}
    </div>
  );
}
