import { useState } from "react";
import {
  CheckIcon,
  Code2Icon,
  CopyIcon,
  CpuIcon,
  FolderIcon,
  GlobeIcon,
  PackageIcon,
  PlusIcon,
  Settings2Icon,
  ShieldCheckIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import {
  MELIS_CURATED_PACKAGE_GROUPS,
  resolveEffectiveMelisPackages,
  type MelisBackend,
  type MelisDistro,
  type MelisEnvEntry,
  type MelisExtraMount,
  type MelisLifecycle,
  type MelisNetworkMode,
  type MelisPkgMode,
  type MelisPkgTiming,
  type MelisSandboxProfile,
  type MelisSeccompMode,
  type MelisWorkspaceMode,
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

type ModalTab = "general" | "workspace" | "network" | "packages" | "limits" | "json";

const TABS: ReadonlyArray<{ readonly id: ModalTab; readonly label: string; readonly icon: typeof Settings2Icon }> = [
  { id: "general", label: "Runtime", icon: Settings2Icon },
  { id: "workspace", label: "Workspace", icon: FolderIcon },
  { id: "network", label: "Network", icon: GlobeIcon },
  { id: "packages", label: "Packages", icon: PackageIcon },
  { id: "limits", label: "Limits", icon: CpuIcon },
  { id: "json", label: "JSON", icon: Code2Icon },
];

const GROUP_LABELS: Readonly<Record<string, string>> = {
  "dev-core": "Dev Core (git, curl, make, patch)",
  text: "Text & Search (jq, ripgrep, fd, tree)",
  python: "Python 3 + Data/YAML/Requests",
  node: "Node.js + npm",
  "pdf-ocr": "PDF & OCR (poppler, qpdf, tesseract)",
  data: "Data & Images (sqlite, numpy, pandas, pillow)",
};

const HTTP_METHODS = ["GET", "HEAD", "POST", "PUT"] as const;
const COMMON_PORTS = [443, 80] as const;

function slugifyProfileId(raw: string): string {
  return raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
}

function numOrFallback(raw: string, fallback: number, minVal: number): number {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(minVal, parsed);
}

export function MelisSandboxProfileModal({
  open,
  initialProfile,
  existingIds,
  isNew,
  onOpenChange,
  onSave,
}: {
  readonly open: boolean;
  readonly initialProfile: MelisSandboxProfile;
  readonly existingIds: ReadonlySet<string>;
  readonly isNew: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onSave: (profile: MelisSandboxProfile) => void;
}) {
  const [draft, setDraft] = useState<MelisSandboxProfile>(initialProfile);
  const [tab, setTab] = useState<ModalTab>("general");
  const [domainInput, setDomainInput] = useState("");
  const [extraPkgInput, setExtraPkgInput] = useState("");
  const [deniedPkgInput, setDeniedPkgInput] = useState("");
  const [mountSrc, setMountSrc] = useState("");
  const [mountTarget, setMountTarget] = useState("");
  const [mountRO, setMountRO] = useState(true);
  const [envKey, setEnvKey] = useState("");
  const [envVal, setEnvVal] = useState("");
  const [copiedJson, setCopiedJson] = useState(false);

  const effectivePkgs = resolveEffectiveMelisPackages(draft);
  const normalizedId = slugifyProfileId(draft.id || draft.name);
  const duplicateId = isNew && normalizedId.length > 0 && existingIds.has(normalizedId);
  const canSave = normalizedId.length > 0 && draft.name.trim().length > 0 && !duplicateId;

  const update = (patch: Partial<MelisSandboxProfile>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
  };

  const addDomain = () => {
    const val = domainInput.trim().toLowerCase();
    if (!val || draft.domains.includes(val)) return;
    update({ domains: [...draft.domains, val] });
    setDomainInput("");
  };

  const addExtraPkg = () => {
    const items = extraPkgInput
      .split(/[\s,]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (items.length === 0) return;
    const next = Array.from(new Set([...draft.extraPkgs, ...items]));
    update({ extraPkgs: next });
    setExtraPkgInput("");
  };

  const addDeniedPkg = () => {
    const items = deniedPkgInput
      .split(/[\s,]+/)
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean);
    if (items.length === 0) return;
    const next = Array.from(new Set([...draft.deniedPkgs, ...items]));
    update({ deniedPkgs: next });
    setDeniedPkgInput("");
  };

  const addMount = () => {
    const source = mountSrc.trim();
    const target = mountTarget.trim();
    if (!source || !target.startsWith("/")) return;
    const next: ReadonlyArray<MelisExtraMount> = [
      ...(draft.extraMounts ?? []),
      { source, target, readOnly: mountRO },
    ];
    update({ extraMounts: next });
    setMountSrc("");
    setMountTarget("");
  };

  const addEnvEntry = () => {
    const key = envKey.trim();
    if (!key) return;
    const existing = (draft.extraEnv ?? []).filter((e) => e.key !== key);
    const next: ReadonlyArray<MelisEnvEntry> = [...existing, { key, value: envVal }];
    update({ extraEnv: next });
    setEnvKey("");
    setEnvVal("");
  };

  const handleSave = () => {
    if (!canSave) return;
    onSave({
      ...draft,
      id: normalizedId,
      name: draft.name.trim(),
      ...(draft.description?.trim() ? { description: draft.description.trim() } : {}),
    });
    onOpenChange(false);
  };

  const jsonPreview = JSON.stringify(
    { ...draft, id: normalizedId || draft.id },
    null,
    2,
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-3xl w-full p-0 overflow-hidden">
        <DialogHeader className="border-b border-border px-5 py-4">
          <div className="flex items-center gap-2">
            <ShieldCheckIcon className="size-4 text-primary" />
            <DialogTitle className="text-base">
              {isNew ? "Create Melis Sandbox Profile" : `Configure Profile: ${initialProfile.name}`}
            </DialogTitle>
          </div>
          <DialogDescription className="text-xs">
            Portable across environments (macOS Apple Container micro-VM &amp; Linux bwrap/OverlayFS). API keys always stay on the host.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap gap-1 border-b border-border bg-muted/30 px-4 py-2">
          {TABS.map(({ id, label, icon: Icon }) => (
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

        <DialogPanel className="max-h-[62vh] overflow-y-auto px-5 py-4 space-y-4">
          {tab === "general" && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">Profile Name</span>
                  <Input
                    value={draft.name}
                    onChange={(e) => {
                      const nextName = e.target.value;
                      update({
                        name: nextName,
                        ...(isNew ? { id: slugifyProfileId(nextName) } : {}),
                      });
                    }}
                    placeholder="Alpine · Offline Code"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">Profile ID</span>
                  <Input
                    value={draft.id}
                    disabled={!isNew}
                    onChange={(e) => update({ id: slugifyProfileId(e.target.value) })}
                    placeholder="alpine-offline-code"
                    className="font-mono"
                  />
                  {duplicateId && (
                    <span className="text-[11px] text-destructive">Profile ID already exists.</span>
                  )}
                </label>
              </div>

              <label className="block space-y-1 text-xs">
                <span className="font-medium text-foreground">Description</span>
                <Input
                  value={draft.description ?? ""}
                  onChange={(e) => update({ description: e.target.value })}
                  placeholder="Short description of what this sandbox profile is for"
                />
              </label>

              <div className="space-y-1.5">
                <div className="text-xs font-medium text-foreground">Linux Base Distro &amp; Package Manager</div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  {(
                    [
                      {
                        id: "alpine" as MelisDistro,
                        title: "Alpine 3.21 (apk)",
                        sub: "Ultra-lean (~8 MB rootfs), fast boot, musl",
                      },
                      {
                        id: "debian" as MelisDistro,
                        title: "Debian Bookworm (apt / dpkg)",
                        sub: "glibc compatibility for Python wheels, pandas, PDF/OCR",
                      },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => update({ distro: opt.id })}
                      className={cn(
                        "rounded-lg border p-3 text-left transition-colors",
                        draft.distro === opt.id
                          ? "border-primary bg-primary/5"
                          : "border-border hover:bg-muted/40",
                      )}
                    >
                      <div className="text-xs font-semibold text-foreground">{opt.title}</div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground">{opt.sub}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">Sandbox Backend</span>
                  <select
                    value={draft.backend}
                    onChange={(e) => update({ backend: e.target.value as MelisBackend })}
                    className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
                  >
                    <option value="auto">Auto (Apple Container on macOS · Warm OverlayFS on Linux)</option>
                    <option value="apple-container">macOS · Apple Container (Virtualization.framework)</option>
                    <option value="warm-overlay">Linux · Warm OverlayFS + bwrap + seccomp-unotify</option>
                    <option value="cold-bwrap">Linux · Cold bwrap (host RO bind)</option>
                    <option value="nsjail">Linux · nsjail + kafel</option>
                    <option value="none">Unsandboxed (requires Strict = off)</option>
                  </select>
                </label>

                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">OCI Base Image Override (optional)</span>
                  <Input
                    value={draft.image ?? ""}
                    onChange={(e) => update({ image: e.target.value })}
                    placeholder={draft.distro === "debian" ? "debian:bookworm-slim" : "alpine:3.21"}
                    className="font-mono"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 gap-2 rounded-lg border border-border p-3">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-medium text-foreground">Fail-Closed Strict Isolation</div>
                    <div className="text-[11px] text-muted-foreground">
                      Refuse execution instead of falling back to unsandboxed host shell if backend is unavailable.
                    </div>
                  </div>
                  <Switch checked={draft.strict} onCheckedChange={(v) => update({ strict: v })} />
                </div>
                <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-2">
                  <div>
                    <div className="text-xs font-medium text-foreground">Read-Only Root Filesystem</div>
                    <div className="text-[11px] text-muted-foreground">
                      Mounts container root read-only (only /workspace, /melis, and /tmp remain writable).
                    </div>
                  </div>
                  <Switch
                    checked={draft.readOnlyRootfs}
                    onCheckedChange={(v) => update({ readOnlyRootfs: v })}
                  />
                </div>
                <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-2">
                  <div>
                    <div className="text-xs font-medium text-foreground">Drop to Unprivileged UID 1000</div>
                    <div className="text-[11px] text-muted-foreground">
                      Runs agent shell commands as UID 1000 when multi-UID user namespaces are available on Linux.
                    </div>
                  </div>
                  <Switch checked={draft.dropUid} onCheckedChange={(v) => update({ dropUid: v })} />
                </div>
              </div>
            </div>
          )}

          {tab === "workspace" && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-foreground">Workspace Mount Mode</div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {(
                    [
                      {
                        id: "project" as MelisWorkspaceMode,
                        title: "Project (Read/Write)",
                        sub: "Mounts active repo/worktree at /workspace.",
                      },
                      {
                        id: "project-ro" as MelisWorkspaceMode,
                        title: "Project Read-Only",
                        sub: "Repo at /workspace:ro + writable /outputs.",
                      },
                      {
                        id: "disposable" as MelisWorkspaceMode,
                        title: "Disposable Sandbox",
                        sub: "Zero host repo mounted. Collects /workspace/outputs.",
                      },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => update({ workspaceMode: opt.id })}
                      className={cn(
                        "rounded-lg border p-3 text-left transition-colors",
                        draft.workspaceMode === opt.id
                          ? "border-primary bg-primary/5"
                          : "border-border hover:bg-muted/40",
                      )}
                    >
                      <div className="text-xs font-semibold text-foreground">{opt.title}</div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground">{opt.sub}</div>
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 rounded-lg border border-border p-3">
                <div>
                  <div className="text-xs font-medium text-foreground">Mask Project Secret Files</div>
                  <div className="text-[11px] text-muted-foreground">
                    Over-mounts <code>.env*</code>, <code>*.key</code>, <code>*.pem</code>, and <code>.npmrc</code> with <code>/dev/null</code> inside the sandbox.
                  </div>
                </div>
                <Switch
                  checked={draft.maskProjectSecrets}
                  onCheckedChange={(v) => update({ maskProjectSecrets: v })}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">Container Lifecycle</span>
                  <select
                    value={draft.lifecycle}
                    onChange={(e) => update({ lifecycle: e.target.value as MelisLifecycle })}
                    className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
                  >
                    <option value="idle-5m">Warm session (reap after 5m idle)</option>
                    <option value="idle-15m">Warm session (reap after 15m idle)</option>
                    <option value="per-turn">Fresh sandbox per turn</option>
                    <option value="manual">Keep until session closes</option>
                  </select>
                </label>

                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">Output Directory</span>
                  <Input
                    value={draft.outputDir}
                    onChange={(e) => update({ outputDir: e.target.value })}
                    placeholder="/workspace/outputs"
                    className="font-mono"
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">Max Collected Artifacts Total (MB)</span>
                  <Input
                    type="number"
                    min={1}
                    value={draft.maxArtifactsTotalMB}
                    onChange={(e) =>
                      update({ maxArtifactsTotalMB: numOrFallback(e.target.value, 50, 1) })
                    }
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">Max Single Artifact File (MB)</span>
                  <Input
                    type="number"
                    min={1}
                    value={draft.maxArtifactFileMB}
                    onChange={(e) =>
                      update({ maxArtifactFileMB: numOrFallback(e.target.value, 12, 1) })
                    }
                  />
                </label>
              </div>

              <div className="space-y-2 rounded-lg border border-border p-3">
                <div className="text-xs font-medium text-foreground">Extra Host Mounts (optional)</div>
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    value={mountSrc}
                    onChange={(e) => setMountSrc(e.target.value)}
                    placeholder="Host path (e.g. /data/datasets)"
                    className="flex-1 min-w-40 font-mono text-xs"
                  />
                  <Input
                    value={mountTarget}
                    onChange={(e) => setMountTarget(e.target.value)}
                    placeholder="Container path (/mnt/data)"
                    className="flex-1 min-w-36 font-mono text-xs"
                  />
                  <label className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                    <Switch checked={mountRO} onCheckedChange={setMountRO} />
                    RO
                  </label>
                  <Button type="button" size="xs" variant="outline" onClick={addMount}>
                    <PlusIcon className="size-3.5" /> Add
                  </Button>
                </div>
                {(draft.extraMounts ?? []).length > 0 && (
                  <div className="space-y-1 pt-1">
                    {(draft.extraMounts ?? []).map((m, idx) => (
                      <div
                        key={`${m.source}:${m.target}:${idx}`}
                        className="flex items-center justify-between rounded-md bg-muted/50 px-2.5 py-1.5 text-xs font-mono"
                      >
                        <span className="truncate">
                          {m.source} → {m.target} ({m.readOnly ? "ro" : "rw"})
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            update({
                              extraMounts: (draft.extraMounts ?? []).filter((_, i) => i !== idx),
                            })
                          }
                          className="text-muted-foreground hover:text-destructive"
                        >
                          <Trash2Icon className="size-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === "network" && (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-foreground">Outbound Network Access</div>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {(
                    [
                      {
                        id: "off" as MelisNetworkMode,
                        title: "Off (Offline)",
                        sub: "Zero network (--network none / --unshare-net).",
                      },
                      {
                        id: "allowlist" as MelisNetworkMode,
                        title: "Domain Allowlist",
                        sub: "Host UDS egress proxy with domain, port & byte caps.",
                      },
                      {
                        id: "host" as MelisNetworkMode,
                        title: "Host Network",
                        sub: "Direct outbound access (use with caution).",
                      },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => update({ netMode: opt.id })}
                      className={cn(
                        "rounded-lg border p-3 text-left transition-colors",
                        draft.netMode === opt.id
                          ? "border-primary bg-primary/5"
                          : "border-border hover:bg-muted/40",
                      )}
                    >
                      <div className="text-xs font-semibold text-foreground">{opt.title}</div>
                      <div className="mt-0.5 text-[11px] text-muted-foreground">{opt.sub}</div>
                    </button>
                  ))}
                </div>
              </div>

              {draft.netMode === "allowlist" && (
                <div className="space-y-3 rounded-lg border border-border p-3">
                  <div className="space-y-1.5">
                    <div className="text-xs font-medium text-foreground">
                      Allowed Domains (RFC1918, loopback &amp; cloud metadata IPs are always blocked)
                    </div>
                    <div className="flex gap-2">
                      <Input
                        value={domainInput}
                        onChange={(e) => setDomainInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            addDomain();
                          }
                        }}
                        placeholder="e.g. api.github.com or *.pypi.org"
                        className="font-mono text-xs"
                      />
                      <Button type="button" size="sm" variant="outline" onClick={addDomain}>
                        <PlusIcon className="size-3.5" /> Add
                      </Button>
                    </div>
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {draft.domains.length === 0 ? (
                        <span className="text-[11px] text-muted-foreground">
                          No domains added yet — all outbound requests will be denied.
                        </span>
                      ) : (
                        draft.domains.map((d) => (
                          <Badge key={d} variant="secondary" className="gap-1 font-mono text-[11px]">
                            {d}
                            <button
                              type="button"
                              onClick={() =>
                                update({ domains: draft.domains.filter((x) => x !== d) })
                              }
                            >
                              <XIcon className="size-3" />
                            </button>
                          </Badge>
                        ))
                      )}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 border-t border-border/60 pt-3">
                    <div className="space-y-1.5">
                      <div className="text-xs font-medium text-foreground">Allowed HTTP Methods</div>
                      <div className="flex flex-wrap gap-1.5">
                        {HTTP_METHODS.map((m) => {
                          const active = draft.allowedMethods.includes(m);
                          return (
                            <button
                              key={m}
                              type="button"
                              onClick={() =>
                                update({
                                  allowedMethods: active
                                    ? draft.allowedMethods.filter((x) => x !== m)
                                    : [...draft.allowedMethods, m],
                                })
                              }
                              className={cn(
                                "rounded-md border px-2 py-1 text-[11px] font-mono",
                                active
                                  ? "border-primary bg-primary/10 text-foreground"
                                  : "border-border text-muted-foreground",
                              )}
                            >
                              {m}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <div className="space-y-1.5">
                      <div className="text-xs font-medium text-foreground">Allowed Ports</div>
                      <div className="flex flex-wrap gap-1.5">
                        {COMMON_PORTS.map((port) => {
                          const active = draft.allowedPorts.includes(port);
                          return (
                            <button
                              key={port}
                              type="button"
                              onClick={() =>
                                update({
                                  allowedPorts: active
                                    ? draft.allowedPorts.filter((x) => x !== port)
                                    : [...draft.allowedPorts, port],
                                })
                              }
                              className={cn(
                                "rounded-md border px-2 py-1 text-[11px] font-mono",
                                active
                                  ? "border-primary bg-primary/10 text-foreground"
                                  : "border-border text-muted-foreground",
                              )}
                            >
                              :{port}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-3 border-t border-border/60 pt-3">
                    <label className="space-y-1 text-xs">
                      <span className="font-medium">Max Requests</span>
                      <Input
                        type="number"
                        min={1}
                        value={draft.netMaxRequests}
                        onChange={(e) =>
                          update({ netMaxRequests: numOrFallback(e.target.value, 60, 1) })
                        }
                      />
                    </label>
                    <label className="space-y-1 text-xs">
                      <span className="font-medium">Max Resp (MB)</span>
                      <Input
                        type="number"
                        min={1}
                        max={50}
                        value={draft.netMaxResponseMB}
                        onChange={(e) =>
                          update({ netMaxResponseMB: numOrFallback(e.target.value, 10, 1) })
                        }
                      />
                    </label>
                    <label className="space-y-1 text-xs">
                      <span className="font-medium">Grant TTL (min)</span>
                      <Input
                        type="number"
                        min={1}
                        value={draft.netGrantTTLMin}
                        onChange={(e) =>
                          update({ netGrantTTLMin: numOrFallback(e.target.value, 15, 1) })
                        }
                      />
                    </label>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === "packages" && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">
                    Package Broker Mode ({draft.distro === "debian" ? "apt / dpkg" : "apk"})
                  </span>
                  <select
                    value={draft.pkgMode}
                    onChange={(e) => update({ pkgMode: e.target.value as MelisPkgMode })}
                    className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
                  >
                    <option value="curated">Curated Groups + Extra Packages (verified offline)</option>
                    <option value="allowlist">Explicit Package Allowlist Only</option>
                    <option value="disabled">Disabled (frozen base image)</option>
                  </select>
                </label>

                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">Install Timing</span>
                  <select
                    value={draft.pkgTiming}
                    onChange={(e) => update({ pkgTiming: e.target.value as MelisPkgTiming })}
                    className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
                  >
                    <option value="on-demand">On-demand when agent runs {draft.distro === "debian" ? "apt-get install" : "apk add"}</option>
                    <option value="preinstall">Pre-install at session start</option>
                  </select>
                </label>
              </div>

              {draft.pkgMode === "curated" && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-foreground">
                      Curated {draft.distro === "debian" ? "Debian (apt)" : "Alpine (apk)"} Groups
                    </span>
                    <Badge variant="outline" className="text-[11px]">
                      {effectivePkgs.length} effective packages
                    </Badge>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    {Object.entries(MELIS_CURATED_PACKAGE_GROUPS[draft.distro]).map(
                      ([groupId, pkgs]) => {
                        const checked = draft.groups.includes(groupId);
                        return (
                          <button
                            key={groupId}
                            type="button"
                            onClick={() =>
                              update({
                                groups: checked
                                  ? draft.groups.filter((g) => g !== groupId)
                                  : [...draft.groups, groupId],
                              })
                            }
                            className={cn(
                              "rounded-lg border p-2.5 text-left transition-colors",
                              checked
                                ? "border-primary bg-primary/5"
                                : "border-border hover:bg-muted/40",
                            )}
                          >
                            <div className="text-xs font-medium text-foreground">
                              {GROUP_LABELS[groupId] ?? groupId}
                            </div>
                            <div className="mt-1 font-mono text-[10px] text-muted-foreground truncate">
                              {pkgs.join(", ")}
                            </div>
                          </button>
                        );
                      },
                    )}
                  </div>
                </div>
              )}

              {draft.pkgMode !== "disabled" && (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5 rounded-lg border border-border p-3">
                    <div className="text-xs font-medium text-foreground">Extra Allowed Packages</div>
                    <div className="flex gap-1.5">
                      <Input
                        value={extraPkgInput}
                        onChange={(e) => setExtraPkgInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            addExtraPkg();
                          }
                        }}
                        placeholder="e.g. ffmpeg, graphviz"
                        className="font-mono text-xs"
                      />
                      <Button type="button" size="xs" variant="outline" onClick={addExtraPkg}>
                        Add
                      </Button>
                    </div>
                    <div className="flex flex-wrap gap-1 pt-1">
                      {draft.extraPkgs.map((pkg) => (
                        <Badge key={pkg} variant="secondary" className="gap-1 font-mono text-[11px]">
                          {pkg}
                          <button
                            type="button"
                            onClick={() =>
                              update({ extraPkgs: draft.extraPkgs.filter((x) => x !== pkg) })
                            }
                          >
                            <XIcon className="size-3" />
                          </button>
                        </Badge>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1.5 rounded-lg border border-border p-3">
                    <div className="text-xs font-medium text-foreground">Denied Packages</div>
                    <div className="flex gap-1.5">
                      <Input
                        value={deniedPkgInput}
                        onChange={(e) => setDeniedPkgInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            addDeniedPkg();
                          }
                        }}
                        placeholder="e.g. curl"
                        className="font-mono text-xs"
                      />
                      <Button type="button" size="xs" variant="outline" onClick={addDeniedPkg}>
                        Deny
                      </Button>
                    </div>
                    <div className="flex flex-wrap gap-1 pt-1">
                      {draft.deniedPkgs.map((pkg) => (
                        <Badge key={pkg} variant="destructive" className="gap-1 font-mono text-[11px]">
                          {pkg}
                          <button
                            type="button"
                            onClick={() =>
                              update({ deniedPkgs: draft.deniedPkgs.filter((x) => x !== pkg) })
                            }
                          >
                            <XIcon className="size-3" />
                          </button>
                        </Badge>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">Mirror URL Override (optional)</span>
                  <Input
                    value={draft.mirrorUrl ?? ""}
                    onChange={(e) => update({ mirrorUrl: e.target.value })}
                    placeholder={
                      draft.distro === "debian"
                        ? "https://deb.debian.org/debian"
                        : "https://dl-cdn.alpinelinux.org/alpine"
                    }
                    className="font-mono"
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-foreground">Overlay Upperdir Quota (MB)</span>
                  <Input
                    type="number"
                    min={64}
                    value={draft.maxUpperMB}
                    onChange={(e) =>
                      update({ maxUpperMB: numOrFallback(e.target.value, 512, 64) })
                    }
                  />
                </label>
              </div>
            </div>
          )}

          {tab === "limits" && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <label className="space-y-1 text-xs">
                  <span className="font-medium">Memory Limit (MB)</span>
                  <Input
                    type="number"
                    min={256}
                    value={draft.memoryMB}
                    onChange={(e) => update({ memoryMB: numOrFallback(e.target.value, 2048, 256) })}
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium">vCPUs</span>
                  <Input
                    type="number"
                    min={1}
                    max={32}
                    value={draft.cpus}
                    onChange={(e) => update({ cpus: numOrFallback(e.target.value, 2, 1) })}
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium">Max PIDs</span>
                  <Input
                    type="number"
                    min={16}
                    value={draft.maxPids}
                    onChange={(e) => update({ maxPids: numOrFallback(e.target.value, 128, 16) })}
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium">Command Timeout (s)</span>
                  <Input
                    type="number"
                    min={5}
                    value={draft.timeoutSec}
                    onChange={(e) => update({ timeoutSec: numOrFallback(e.target.value, 120, 5) })}
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium">Max File Size (MB)</span>
                  <Input
                    type="number"
                    min={16}
                    value={draft.maxFileSizeMB}
                    onChange={(e) =>
                      update({ maxFileSizeMB: numOrFallback(e.target.value, 256, 16) })
                    }
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium">/tmp tmpfs (MB)</span>
                  <Input
                    type="number"
                    min={32}
                    value={draft.tmpfsMB}
                    onChange={(e) => update({ tmpfsMB: numOrFallback(e.target.value, 256, 32) })}
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium">Open Files (NOFILE)</span>
                  <Input
                    type="number"
                    min={128}
                    value={draft.nofile}
                    onChange={(e) => update({ nofile: numOrFallback(e.target.value, 1024, 128) })}
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium">Max Output (KB)</span>
                  <Input
                    type="number"
                    min={16}
                    value={draft.maxOutputKB}
                    onChange={(e) => update({ maxOutputKB: numOrFallback(e.target.value, 256, 16) })}
                  />
                </label>
                <label className="space-y-1 text-xs">
                  <span className="font-medium">Max Agent Steps</span>
                  <Input
                    type="number"
                    min={1}
                    max={200}
                    value={draft.maxTurns}
                    onChange={(e) => update({ maxTurns: numOrFallback(e.target.value, 32, 1) })}
                  />
                </label>
              </div>

              <label className="block space-y-1 text-xs">
                <span className="font-medium text-foreground">Linux Seccomp Filter Mode</span>
                <select
                  value={draft.seccompMode}
                  onChange={(e) => update({ seccompMode: e.target.value as MelisSeccompMode })}
                  className="h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground"
                >
                  <option value="unotify">seccomp-unotify (audit denied syscalls + fallback to static BPF)</option>
                  <option value="static-bpf">Static seccomp-BPF allowlist only</option>
                </select>
              </label>

              <div className="space-y-2 rounded-lg border border-border p-3">
                <div className="text-xs font-medium text-foreground">
                  Safe Sandbox Env Vars (API_KEY / SECRET / TOKEN keys are blocked)
                </div>
                <div className="flex flex-wrap gap-2">
                  <Input
                    value={envKey}
                    onChange={(e) => setEnvKey(e.target.value)}
                    placeholder="KEY"
                    className="w-36 font-mono text-xs"
                  />
                  <Input
                    value={envVal}
                    onChange={(e) => setEnvVal(e.target.value)}
                    placeholder="value"
                    className="flex-1 min-w-36 font-mono text-xs"
                  />
                  <Button type="button" size="xs" variant="outline" onClick={addEnvEntry}>
                    <PlusIcon className="size-3.5" /> Set
                  </Button>
                </div>
                {(draft.extraEnv ?? []).length > 0 && (
                  <div className="space-y-1 pt-1">
                    {(draft.extraEnv ?? []).map((e) => (
                      <div
                        key={e.key}
                        className="flex items-center justify-between rounded-md bg-muted/50 px-2.5 py-1 text-xs font-mono"
                      >
                        <span className="truncate">
                          {e.key}={e.value}
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            update({
                              extraEnv: (draft.extraEnv ?? []).filter((x) => x.key !== e.key),
                            })
                          }
                          className="text-muted-foreground hover:text-destructive"
                        >
                          <Trash2Icon className="size-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === "json" && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs text-muted-foreground">
                  Exact JSON profile payload passed to <code>melis rpc</code>
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    void navigator.clipboard.writeText(jsonPreview);
                    setCopiedJson(true);
                    setTimeout(() => setCopiedJson(false), 1500);
                  }}
                >
                  {copiedJson ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
                  {copiedJson ? "Copied" : "Copy JSON"}
                </Button>
              </div>
              <pre className="max-h-96 overflow-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-[11px] leading-relaxed text-foreground">
                {jsonPreview}
              </pre>
            </div>
          )}
        </DialogPanel>

        <DialogFooter className="border-t border-border px-5 py-3">
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" size="sm" disabled={!canSave} onClick={handleSave}>
            {isNew ? "Create Profile" : "Save Profile"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
