import { useState } from "react";
import {
  CheckIcon,
  Code2Icon,
  CopyIcon,
  CpuIcon,
  KeyRoundIcon,
  PlusIcon,
  ServerIcon,
  SparklesIcon,
  Trash2Icon,
} from "lucide-react";
import {
  MELIS_LLM_PROVIDER_PRESETS,
  toPiModelsJsonProvider,
  type MelisLlmModelSpec,
  type MelisLlmProviderConfig,
} from "@t3tools/provider-melis/settings";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";

const SECRET_REDACTED = "\u2022\u2022\u2022\u2022\u2022\u2022";

type ModalTab = "endpoint" | "models" | "json";

function slugifyProviderId(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function MelisLlmProviderModal({
  open,
  initialProviderId,
  initialConfig,
  initialApiKey,
  existingIds,
  isNew,
  onOpenChange,
  onSave,
}: {
  readonly open: boolean;
  readonly initialProviderId: string;
  readonly initialConfig: MelisLlmProviderConfig;
  readonly initialApiKey: string;
  readonly existingIds: ReadonlySet<string>;
  readonly isNew: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSave: (input: {
    readonly providerId: string;
    readonly config: MelisLlmProviderConfig;
    readonly apiKey: string;
  }) => void;
}) {
  const [tab, setTab] = useState<ModalTab>("endpoint");
  const [providerId, setProviderId] = useState(initialProviderId);
  const [draft, setDraft] = useState<MelisLlmProviderConfig>(initialConfig);
  const [apiKey, setApiKey] = useState(initialApiKey);
  const [newModelId, setNewModelId] = useState("");
  const [newModelName, setNewModelName] = useState("");
  const [newModelCtx, setNewModelCtx] = useState("128000");
  const [newModelReasoning, setNewModelReasoning] = useState(false);
  const [copiedJson, setCopiedJson] = useState(false);

  const normalizedId = slugifyProviderId(providerId);
  const duplicateId = isNew && normalizedId.length > 0 && existingIds.has(normalizedId);
  const canSave =
    normalizedId.length > 0 && draft.baseUrl.trim().length > 0 && !duplicateId;

  const update = (patch: Partial<MelisLlmProviderConfig>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  const applyPreset = (presetId: string) => {
    const preset = MELIS_LLM_PROVIDER_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    if (isNew) {
      let id = preset.id;
      let n = 2;
      while (existingIds.has(id)) {
        id = `${preset.id}-${n++}`;
      }
      setProviderId(id);
    }
    setDraft(preset.config);
  };

  const addModel = () => {
    const id = newModelId.trim();
    if (!id) return;
    if (draft.models.some((m) => m.id === id)) return;
    const ctx = Number.parseInt(newModelCtx, 10);
    const nextModel: MelisLlmModelSpec = {
      id,
      ...(newModelName.trim() ? { name: newModelName.trim() } : {}),
      reasoning: newModelReasoning,
      ...(Number.isFinite(ctx) && ctx > 0 ? { contextWindow: ctx } : {}),
    };
    update({ models: [...draft.models, nextModel] });
    setNewModelId("");
    setNewModelName("");
    setNewModelReasoning(false);
  };

  const handleSave = () => {
    if (!canSave) return;
    onSave({
      providerId: normalizedId,
      config: {
        ...draft,
        baseUrl: draft.baseUrl.trim(),
        ...(draft.name?.trim() ? { name: draft.name.trim() } : {}),
        ...(draft.apiKeyEnv?.trim() ? { apiKeyEnv: draft.apiKeyEnv.trim() } : {}),
      },
      apiKey,
    });
    onOpenChange(false);
  };

  const piJsonPreview = JSON.stringify(
    {
      providers: {
        [normalizedId || "custom"]: toPiModelsJsonProvider(draft),
      },
    },
    null,
    2,
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-2xl w-full p-0 overflow-hidden">
        <DialogHeader className="border-b border-border px-5 py-4">
          <div className="flex items-center gap-2">
            <ServerIcon className="size-4 text-primary" />
            <DialogTitle className="text-base">
              {isNew
                ? "Add LLM Provider"
                : `Configure LLM Provider: ${initialConfig.name || initialProviderId}`}
            </DialogTitle>
          </div>
          <DialogDescription className="text-xs">
            Pi-compatible OpenAI endpoint catalog. Models appear in the composer as{" "}
            <code className="font-mono">{normalizedId || "provider"}/&lt;model&gt;</code>. API keys stay strictly on the host.
          </DialogDescription>
        </DialogHeader>

        <div className="flex gap-1 border-b border-border bg-muted/30 px-4 py-2">
          {(
            [
              { id: "endpoint" as ModalTab, label: "Endpoint & Auth", icon: KeyRoundIcon },
              {
                id: "models" as ModalTab,
                label: `Models (${draft.models.length})`,
                icon: CpuIcon,
              },
              { id: "json" as ModalTab, label: "Pi models.json", icon: Code2Icon },
            ] as const
          ).map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors",
                tab === id
                  ? "bg-background text-foreground shadow-xs ring-1 ring-border"
                  : "text-muted-foreground hover:text-foreground hover:bg-muted/60",
              )}
            >
              <Icon className="size-3.5" />
              {label}
            </button>
          ))}
        </div>

        <DialogPanel className="max-h-[60vh] overflow-y-auto px-5 py-4 space-y-4">
          {tab === "endpoint" && (
            <div className="space-y-4">
              {isNew && (
                <div className="space-y-1.5">
                  <div className="text-xs font-medium text-foreground">Quick Presets</div>
                  <div className="flex flex-wrap gap-1.5">
                    {MELIS_LLM_PROVIDER_PRESETS.map((preset) => (
                      <Button
                        key={preset.id}
                        type="button"
                        size="xs"
                        variant={draft.baseUrl === preset.config.baseUrl ? "default" : "outline"}
                        onClick={() => applyPreset(preset.id)}
                      >
                        <SparklesIcon className="size-3" />
                        {preset.label}
                      </Button>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">Provider ID (slug)</span>
                  <Input
                    value={providerId}
                    disabled={!isNew}
                    onChange={(e) => setProviderId(slugifyProviderId(e.target.value))}
                    placeholder="openrouter"
                    className="font-mono"
                  />
                  {duplicateId && (
                    <span className="text-[11px] text-destructive">
                      Provider ID already exists.
                    </span>
                  )}
                </label>

                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">Display Name</span>
                  <Input
                    value={draft.name ?? ""}
                    onChange={(e) => update({ name: e.target.value })}
                    placeholder="OpenRouter"
                  />
                </label>
              </div>

              <label className="block space-y-1 text-xs">
                <span className="font-medium text-foreground">API Base URL</span>
                <Input
                  value={draft.baseUrl}
                  onChange={(e) => update({ baseUrl: e.target.value })}
                  placeholder="https://api.openai.com/v1"
                  className="font-mono"
                />
              </label>

              <div className="space-y-3 rounded-lg border border-border p-3">
                <div className="text-xs font-medium text-foreground">
                  Authentication (Encrypted Secret Store or Host Env Var)
                </div>
                <label className="block space-y-1 text-xs">
                  <span className="text-muted-foreground">
                    API Key (stored encrypted in MelisCode&apos;s secret store; leave blank to use host env var or local endpoint)
                  </span>
                  <Input
                    type="password"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                    placeholder={
                      apiKey === SECRET_REDACTED
                        ? "Saved in secret store"
                        : "sk-..."
                    }
                    className="font-mono"
                  />
                </label>

                <label className="block space-y-1 text-xs">
                  <span className="text-muted-foreground">
                    Fallback Host Env Variable (Pi convention, e.g. <code>OPENAI_API_KEY</code>)
                  </span>
                  <Input
                    value={draft.apiKeyEnv ?? ""}
                    onChange={(e) => update({ apiKeyEnv: e.target.value.toUpperCase() })}
                    placeholder="OPENAI_API_KEY"
                    className="font-mono"
                  />
                </label>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-lg border border-border p-3">
                <div>
                  <div className="text-xs font-medium text-foreground">
                    Auto-discover models from <code>/models</code>
                  </div>
                  <div className="text-[11px] text-muted-foreground">
                    Queries <code>{draft.baseUrl.replace(/\/+$/, "") || "..."}/models</code> and merges discovered models under{" "}
                    <code>{normalizedId || "provider"}/</code>.
                  </div>
                </div>
                <Switch
                  checked={draft.discoverModels}
                  onCheckedChange={(v) => update({ discoverModels: v })}
                />
              </div>
            </div>
          )}

          {tab === "models" && (
            <div className="space-y-4">
              <div className="space-y-2 rounded-lg border border-border p-3">
                <div className="text-xs font-medium text-foreground">Add Model Entry</div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <Input
                    value={newModelId}
                    onChange={(e) => setNewModelId(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        addModel();
                      }
                    }}
                    placeholder="Model ID (e.g. gpt-4.1 or anthropic/claude-sonnet-4)"
                    className="font-mono text-xs"
                  />
                  <Input
                    value={newModelName}
                    onChange={(e) => setNewModelName(e.target.value)}
                    placeholder="Display name (optional)"
                    className="text-xs"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                    Context window:
                    <Input
                      type="number"
                      value={newModelCtx}
                      onChange={(e) => setNewModelCtx(e.target.value)}
                      className="w-28 h-8 font-mono text-xs"
                    />
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Switch
                      checked={newModelReasoning}
                      onCheckedChange={setNewModelReasoning}
                    />
                    Reasoning / Thinking
                  </label>
                  <Button type="button" size="xs" variant="outline" onClick={addModel}>
                    <PlusIcon className="size-3.5" /> Add Model
                  </Button>
                </div>
              </div>

              <div className="space-y-1.5">
                {draft.models.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    No static models declared.{" "}
                    {draft.discoverModels
                      ? "Models will be discovered automatically from /models."
                      : "Add model IDs above or enable /models discovery."}
                  </p>
                ) : (
                  draft.models.map((m) => (
                    <div
                      key={m.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/20 px-3 py-2 text-xs"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono font-medium text-foreground">
                            {normalizedId || "provider"}/{m.id}
                          </span>
                          {m.reasoning && (
                            <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                              Thinking
                            </Badge>
                          )}
                          {m.contextWindow ? (
                            <Badge variant="outline" className="h-4 px-1.5 font-mono text-[10px]">
                              {Math.round(m.contextWindow / 1000)}k ctx
                            </Badge>
                          ) : null}
                        </div>
                        {m.name && m.name !== m.id && (
                          <div className="text-[11px] text-muted-foreground">{m.name}</div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          update({ models: draft.models.filter((x) => x.id !== m.id) })
                        }
                        className="text-muted-foreground hover:text-destructive"
                      >
                        <Trash2Icon className="size-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {tab === "json" && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">
                  Pi-compatible <code>models.json</code> snippet
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    void navigator.clipboard.writeText(piJsonPreview);
                    setCopiedJson(true);
                    setTimeout(() => setCopiedJson(false), 1500);
                  }}
                >
                  {copiedJson ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
                  {copiedJson ? "Copied" : "Copy JSON"}
                </Button>
              </div>
              <pre className="max-h-80 overflow-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-[11px] leading-relaxed text-foreground">
                {piJsonPreview}
              </pre>
            </div>
          )}
        </DialogPanel>

        <DialogFooter className="border-t border-border px-5 py-3">
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" size="sm" disabled={!canSave} onClick={handleSave}>
            {isNew ? "Add Provider" : "Save Provider"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
