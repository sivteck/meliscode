import type { ProviderInstanceConfig } from "@t3tools/contracts";
import { MelisLlmProvidersSection } from "./MelisLlmProvidersSection";
import { MelisSandboxProfilesSection } from "./MelisSandboxProfilesSection";

export function MelisSetupSection({
  instance,
  readOnly,
  onUpdate,
}: {
  readonly instance: ProviderInstanceConfig;
  readonly readOnly: boolean;
  readonly onUpdate: (next: ProviderInstanceConfig) => Promise<boolean>;
}) {
  return (
    <div className="space-y-4">
      <MelisLlmProvidersSection
        instance={instance}
        readOnly={readOnly}
        onUpdate={onUpdate}
      />
      <MelisSandboxProfilesSection
        instance={instance}
        readOnly={readOnly}
        onUpdate={onUpdate}
      />
    </div>
  );
}
