import { ProviderDriverKind } from "@t3tools/contracts";
import { defineProviderClient } from "@t3tools/provider-core/client";

import { MelisSettings } from "./settings.ts";

export const melisClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("melis"),
  label: "Melis",
  settingsSchema: MelisSettings,
  icon: {
    viewBox: "0 0 24 24",
    fill: { light: "#0F0F0F", dark: "#F5F5F5" },
    paths: [
      {
        d: "M19.8 3.2c-5.4.4-9.8 3.3-12.5 7.7-1.6 2.6-2.4 5.5-2.7 8.4l-.1 1.5 1.5-.1c2.9-.3 5.8-1.1 8.4-2.7 4.4-2.7 7.3-7.1 7.7-12.5l.1-2.4-2.4.1zm-6.4 13.1c-1.8 1.1-3.8 1.8-5.9 2.1.4-2.1 1-4.1 2.1-5.9 2.1-3.4 5.4-5.7 9.4-6.3-.6 4-2.9 7.3-5.6 10.1z",
      },
      {
        d: "M5.5 18.5l8.8-8.8 1.1 1.1-8.8 8.8-1.1-1.1z",
      },
    ],
  },
});
