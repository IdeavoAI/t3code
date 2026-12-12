import { startIdeavoSignIn } from "@t3tools/client-runtime/ideavo";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useGT } from "gt-react";
import { useState } from "react";

import { ensureLocalApi } from "../localApi";
import { runEnvironmentSpeech } from "../speech/runEnvironmentSpeech";
import { usePreparedConnection } from "../state/session";
import { useIdeavoSignedIn } from "./useSettings";

export function useIdeavoSignIn(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const signedIn = useIdeavoSignedIn(environmentId);
  const [phase, setPhase] = useState<"idle" | "starting" | "waiting">("idle");
  const [error, setError] = useState("");

  const signIn = async () => {
    if (prepared === null) return;
    setError("");
    setPhase("starting");
    try {
      const started = await runEnvironmentSpeech(startIdeavoSignIn(prepared, window.location.href));
      await ensureLocalApi().shell.openExternal(started.authorizationUrl);
      setPhase("waiting");
    } catch {
      setError(gt`Couldn’t start signing in to Ideavo. Try again.`);
      setPhase("idle");
    }
  };

  return {
    signedIn,
    signIn,
    starting: phase === "starting",
    waiting: phase === "waiting" && !signedIn,
    error,
  };
}
