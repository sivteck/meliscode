import { useRouter } from "@tanstack/react-router";

import type { SettingsPath } from "./settingsSearch";

export function useSettingsSectionPrefetch() {
  const router = useRouter();
  return (to: SettingsPath) => {
    void router.preloadRoute({ to });
  };
}
