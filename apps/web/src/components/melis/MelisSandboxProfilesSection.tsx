import { useState } from "react";
import {
  CheckCircle2Icon,
  CopyIcon,
  GlobeIcon,
  PlusIcon,
  Settings2Icon,
  ShieldCheckIcon,
  Trash2Icon,
  WifiOffIcon,
} from "lucide-react";
import {
  DEFAULT_MELIS_SANDBOX_PROFILES,
  readMelisProfiles,
  type MelisSandboxProfile,
} from "@t3tools/provider-melis/settings";
import type { ProviderInstanceConfig } from "@t3tools/contracts";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { MelisSandboxProfileModal } from "./MelisSandboxProfileModal";

function readDefaultProfileId(config: unknown, profiles: ReadonlyArray<MelisSandboxProfile>): string {
  if (config !== null && typeof config === "object" && "defaultProfileId" in config) {
    const raw = (config as { readonly defaultProfileId?: unknown }).defaultProfileId;
    if (typeof raw === "string" && profiles.some((p) => p.id === raw)) {
      return raw;
    }
  }
  return profiles[0]?.id ?? DEFAULT_MELIS_SANDBOX_PROFILES[0]!.id;
}

export function MelisSandboxProfilesSection({
  instance,
  readOnly,
  onUpdate,
}: {
  readonly instance: ProviderInstanceConfig;
  readonly readOnly: boolean;
  readonly onUpdate: (next: ProviderInstanceConfig) => Promise<boolean>;
}) {
  const profiles = readMelisProfiles(instance.config);
  const defaultProfileId = readDefaultProfileId(instance.config, profiles);

  const [editing, setEditing] = useState<{
    readonly profile: MelisSandboxProfile;
    readonly isNew: boolean;
  } | null>(null);

  const persistProfiles = (
    nextProfiles: ReadonlyArray<MelisSandboxProfile>,
    nextDefaultId: string,
  ) => {
    const currentConfig =
      instance.config !== null && typeof instance.config === "object" && !Array.isArray(instance.config)
        ? (instance.config as Record<string, unknown>)
        : {};
    void onUpdate({
      ...instance,
      config: {
        ...currentConfig,
        defaultProfileId: nextDefaultId,
        sandboxProfiles: nextProfiles,
      },
    });
  };

  const handleSaveProfile = (saved: MelisSandboxProfile) => {
    const exists = profiles.some((p) => p.id === saved.id);
    const nextProfiles = exists
      ? profiles.map((p) => (p.id === saved.id ? saved : p))
      : [...profiles, saved];
    persistProfiles(nextProfiles, defaultProfileId);
  };

  const handleClone = (profile: MelisSandboxProfile) => {
    let suffix = 2;
    let candidate = `${profile.id}-copy`;
    while (profiles.some((p) => p.id === candidate)) {
      candidate = `${profile.id}-${suffix++}`;
    }
    setEditing({
      isNew: true,
      profile: {
        ...profile,
        id: candidate,
        name: `${profile.name} (Copy)`,
      },
    });
  };

  const handleDelete = (id: string) => {
    if (profiles.length <= 1) return;
    const nextProfiles = profiles.filter((p) => p.id !== id);
    const nextDefault = id === defaultProfileId ? (nextProfiles[0]?.id ?? "") : defaultProfileId;
    persistProfiles(nextProfiles, nextDefault);
  };

  const handleCreateNew = () => {
    const base = DEFAULT_MELIS_SANDBOX_PROFILES[0]!;
    let suffix = profiles.length + 1;
    let id = `custom-sandbox-${suffix}`;
    while (profiles.some((p) => p.id === id)) {
      id = `custom-sandbox-${++suffix}`;
    }
    setEditing({
      isNew: true,
      profile: {
        ...base,
        id,
        name: `Custom Sandbox ${suffix}`,
        description: "",
      },
    });
  };

  return (
    <div className="space-y-3 rounded-xl border border-border/80 bg-muted/20 p-3.5">
      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
            <ShieldCheckIcon className="size-3.5 text-primary" />
            Sandbox Profiles
          </div>
          <p className="text-[11px] text-muted-foreground">
            Reusable Linux (Alpine apk / Debian apt) &amp; macOS micro-VM profiles. Portable across environments.
          </p>
        </div>
        {!readOnly && (
          <Button type="button" size="xs" variant="outline" onClick={handleCreateNew}>
            <PlusIcon className="size-3.5" />
            New Profile
          </Button>
        )}
      </div>

      <div className="space-y-2">
        {profiles.map((profile) => {
          const isDefault = profile.id === defaultProfileId;
          return (
            <div
              key={profile.id}
              className="flex flex-col gap-2 rounded-lg border border-border/70 bg-background/80 p-3 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-xs font-semibold text-foreground">{profile.name}</span>
                  {isDefault && (
                    <Badge variant="default" className="h-4 px-1.5 text-[10px]">
                      Default
                    </Badge>
                  )}
                  <Badge variant="outline" className="h-4 px-1.5 font-mono text-[10px]">
                    {profile.distro === "debian" ? "Debian · apt" : "Alpine · apk"}
                  </Badge>
                  <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                    {profile.workspaceMode === "disposable"
                      ? "Disposable"
                      : profile.workspaceMode === "project-ro"
                        ? "Project RO"
                        : "Project RW"}
                  </Badge>
                  <Badge variant="outline" className="h-4 gap-1 px-1.5 text-[10px]">
                    {profile.netMode === "off" ? (
                      <>
                        <WifiOffIcon className="size-2.5" /> Offline
                      </>
                    ) : profile.netMode === "allowlist" ? (
                      <>
                        <GlobeIcon className="size-2.5" /> Allowlist ({profile.domains.length})
                      </>
                    ) : (
                      <>
                        <GlobeIcon className="size-2.5" /> Host Net
                      </>
                    )}
                  </Badge>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                  <span className="font-mono">
                    {profile.memoryMB}MB · {profile.cpus} vCPU · {profile.timeoutSec}s
                  </span>
                  {profile.description && <span className="truncate">· {profile.description}</span>}
                </div>
              </div>

              {!readOnly && (
                <div className="flex shrink-0 items-center gap-1">
                  {!isDefault && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      title="Set as default profile"
                      onClick={() => persistProfiles(profiles, profile.id)}
                    >
                      <CheckCircle2Icon className="size-3.5" />
                      Default
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => setEditing({ profile, isNew: false })}
                  >
                    <Settings2Icon className="size-3.5" />
                    Configure
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    title="Duplicate profile"
                    onClick={() => handleClone(profile)}
                  >
                    <CopyIcon className="size-3.5" />
                  </Button>
                  {profiles.length > 1 && (
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      title="Delete profile"
                      onClick={() => handleDelete(profile.id)}
                    >
                      <Trash2Icon className="size-3.5 text-muted-foreground hover:text-destructive" />
                    </Button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {editing && (
        <MelisSandboxProfileModal
          key={`${editing.profile.id}:${editing.isNew ? "new" : "edit"}`}
          open
          initialProfile={editing.profile}
          existingIds={new Set(profiles.map((p) => p.id))}
          isNew={editing.isNew}
          onOpenChange={(open) => {
            if (!open) setEditing(null);
          }}
          onSave={handleSaveProfile}
        />
      )}
    </div>
  );
}
