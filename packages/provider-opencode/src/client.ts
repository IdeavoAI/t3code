import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { IDEAVO_DRIVER_KIND } from "@t3tools/contracts/ideavo";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { defineProviderClient } from "@t3tools/provider-core/client";

import { OpenCodeSettings } from "./settings.ts";

export const openCodeClient = defineProviderClient({
  driverKind: ProviderDriverKind.make("opencode"),
  label: "OpenCode",
  acpRegistryAgentIds: ["opencode", "opencode-v2"],
  settingsSchema: OpenCodeSettings,
  icon: {
    viewBox: "0 0 32 40",
    fill: { light: "#211E1E", dark: "#F1ECEC" },
    paths: [
      { d: "M24 32H8V16H24V32Z", fill: { light: "#CFCECD", dark: "#4B4646" } },
      { d: "M24 8H8V32H24V8ZM32 40H0V0H32V40Z" },
    ],
  },
});

// Ideavo's hosted models: the OpenCode runtime under Ideavo's own provider identity.
export const ideavoClient = defineProviderClient({
  driverKind: IDEAVO_DRIVER_KIND,
  label: "Ideavo",
  settingsSchema: OpenCodeSettings,
  icon: {
    viewBox: "0 0 641 641",
    fill: { light: "#09090B", dark: "#FAFAFA" },
    paths: [{ d: "M243 10H400V165H243ZM88 167H243L400 322V635H243V322ZM400 167L555 322H400Z" }],
  },
});
