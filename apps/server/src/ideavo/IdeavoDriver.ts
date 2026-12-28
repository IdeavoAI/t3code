import { IDEAVO_DRIVER_KIND } from "@t3tools/contracts/ideavo";
import { makeOpenCodeDriver } from "@t3tools/provider-opencode/server/driver";

export const IdeavoDriver = makeOpenCodeDriver({
  driverKind: IDEAVO_DRIVER_KIND,
  metadata: { displayName: "Ideavo", supportsMultipleInstances: false },
  // Setup checks for OpenCode 2 in the install script's folder first; launch that same binary.
  preferVendorCliInstall: true,
});
