import { getIdeavoSignInStatus, startIdeavoSignIn } from "@t3tools/client-runtime/ideavo";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { useOwnerWindow } from "../lib/ownerWindow";
import { ensureLocalApi } from "../localApi";
import { runEnvironmentSpeech } from "../speech/runEnvironmentSpeech";
import { usePreparedConnection } from "../state/session";
import { useIdeavoSignedIn } from "./useSettings";

export function useIdeavoSignIn(environmentId: EnvironmentId | null) {
  const gt = useGT();
  const view = useOwnerWindow();
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const signedIn = useIdeavoSignedIn(environmentId);
  const [phase, setPhase] = useState<"idle" | "starting" | "waiting">("idle");
  const [error, setError] = useState("");
  const [pendingState, setPendingState] = useState<string | null>(null);
  const waiting = phase === "waiting" && !signedIn;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the browser tab can cancel the sign-in; Core only learns of it by asking when its window is focused again
  useEffect(() => {
    if (!waiting || prepared === null || pendingState === null) return;
    const checkPending = () => {
      runEnvironmentSpeech(getIdeavoSignInStatus(prepared, pendingState)).then(
        ({ pending }) => {
          if (!pending) setPhase("idle");
        },
        () => undefined,
      );
    };
    view.addEventListener("focus", checkPending);
    return () => view.removeEventListener("focus", checkPending);
  }, [view, waiting, prepared, pendingState]);

  const signIn = async () => {
    if (prepared === null) return;
    setError("");
    setPhase("starting");
    try {
      const started = await runEnvironmentSpeech(startIdeavoSignIn(prepared, window.location.href));
      await ensureLocalApi().shell.openExternal(started.authorizationUrl);
      setPendingState(started.state);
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
    waiting,
    error,
  };
}
