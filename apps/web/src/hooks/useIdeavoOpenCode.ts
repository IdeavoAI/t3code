import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  IDEAVO_OPENCODE_MIN_VERSION,
  IDEAVO_PROVIDER_INSTANCE_ID,
} from "@t3tools/contracts/ideavo";
import { type ServerProvider } from "@t3tools/contracts/server";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Atom from "effect/reactivity/Atom";
import { useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useEnvironmentQuery } from "../state/query";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { useAtomCommand } from "../state/use-atom-command";

const QUIET = { reportFailure: false, reportDefect: false } as const;
const noProvidersAtom = Atom.make<ReadonlyArray<ServerProvider>>([]);

/** Ideavo runs on the OpenCode CLI: whether it is missing here, and an install for it. */
export function useIdeavoOpenCode(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const m = useMessages();
  const providers = useAtomValue(
    environmentId ? providersIgnoringCheckedAtAtom(environmentId) : noProvidersAtom,
  );
  const provider = providers.find((entry) => entry.instanceId === IDEAVO_PROVIDER_INSTANCE_ID);
  const version = provider?.installedVersion ?? provider?.version ?? null;
  const ready =
    provider?.installed === true &&
    version !== null &&
    compareSemverVersions(version, IDEAVO_OPENCODE_MIN_VERSION) >= 0;
  // Installing a provider's CLI is a provider-management action on the server.
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canInstall = canManage && provider?.setup?.canInstall === true;
  const target =
    environmentId && canInstall
      ? { environmentId, input: { instanceId: IDEAVO_PROVIDER_INSTANCE_ID } }
      : null;
  const installState = useEnvironmentQuery(
    target ? serverEnvironment.providerInstallState(target) : null,
    m,
  ).data;
  const startInstall = useAtomCommand(serverEnvironment.startProviderInstall, QUIET);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState("");

  const phase = installState?.phase;
  const installing =
    starting || phase === "downloading" || phase === "extracting" || phase === "verifying";
  const error =
    startError ||
    (phase === "failed" ? (installState?.message ?? gt`OpenCode didn’t install. Try again.`) : "");

  const install = async () => {
    if (!target) return;
    setStartError("");
    setStarting(true);
    const result = await startInstall(target);
    setStarting(false);
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    const cause = squashAtomCommandFailure(result);
    setStartError(
      (cause instanceof Error ? thrownErrorMessage(cause, m) : null) ??
        gt`OpenCode didn’t install. Try again.`,
    );
  };

  return {
    // Unknown until the server reports the Ideavo provider, so nothing flashes an install step.
    // An OpenCode older than 2 counts as missing; installing replaces it with the current release.
    missing: provider !== undefined && !ready,
    canInstall,
    installing,
    error,
    install,
  };
}
