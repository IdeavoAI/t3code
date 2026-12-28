import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { getIdeavoAccount, signOutOfIdeavo } from "@t3tools/client-runtime/ideavo";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react";
import { useState } from "react";
import { useIdeavoOpenCode } from "../../hooks/useIdeavoOpenCode";
import { useIdeavoSignIn } from "../../hooks/useIdeavoSignIn";
import { runEnvironmentSpeech } from "../../speech/runEnvironmentSpeech";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentScope, usePreparedConnection } from "../../state/session";
import { IdeavoIcon } from "../Icons";
import { IdeavoTermsNotice } from "../IdeavoTermsNotice";
import { Button } from "../ui/button";
import { useCloudRead } from "./CloudVoiceConfiguration";
import { RedactedSensitiveText } from "./RedactedSensitiveText";
import { SettingsRow } from "./settingsLayout";

export function IdeavoAccountRow({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const canManage = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const ideavo = useIdeavoSignIn(environmentId);
  const openCode = useIdeavoOpenCode(environmentId);
  const remote = environmentId !== usePrimaryEnvironmentId();
  const [account] = useCloudRead(canManage && ideavo.signedIn ? prepared : null, getIdeavoAccount);
  const [signingOut, setSigningOut] = useState(false);
  const [signOutError, setSignOutError] = useState("");

  if (!canManage || prepared === null) return null;
  const email = AsyncResult.isSuccess(account) ? (account.value?.email ?? null) : null;
  const error = signOutError || (openCode.missing ? openCode.error : ideavo.error);

  const signOut = async () => {
    setSignOutError("");
    setSigningOut(true);
    try {
      await runEnvironmentSpeech(signOutOfIdeavo(prepared));
    } catch {
      setSignOutError(gt`Couldn’t sign out of Ideavo. Try again.`);
    }
    setSigningOut(false);
  };

  return (
    <SettingsRow
      title={gt`Account`}
      description={
        ideavo.signedIn && !openCode.missing && email ? (
          <span>
            <T>
              Signed in as{" "}
              <RedactedSensitiveText
                key={email}
                value={email}
                ariaLabel={gt`Toggle account email visibility`}
                revealTooltip={gt`Click to reveal email`}
                hideTooltip={gt`Click to hide email`}
                className="max-w-full truncate"
              />
            </T>
          </span>
        ) : openCode.missing ? (
          openCode.installing ? (
            gt`Installing OpenCode, which runs Ideavo models.`
          ) : openCode.canInstall ? (
            gt`Ideavo models run on OpenCode. Install it, then sign in.`
          ) : (
            gt`Ideavo models run on OpenCode. Install it from opencode.ai, then sign in.`
          )
        ) : ideavo.signedIn ? (
          gt`Ideavo models are ready to use in the model picker.`
        ) : remote ? (
          gt`Sign in to Ideavo in Core on that computer to use Ideavo models.`
        ) : ideavo.waiting ? (
          gt`Finish signing in in your browser, then come back here.`
        ) : (
          <>
            {gt`Sign in with your Ideavo account to use Ideavo models.`} <IdeavoTermsNotice />
          </>
        )
      }
      status={
        error ? (
          <span className="text-destructive" role="alert">
            {error}
          </span>
        ) : undefined
      }
      control={
        <div className="flex items-center gap-2">
          {openCode.missing && openCode.canInstall ? (
            <Button
              size="sm"
              variant="outline"
              disabled={openCode.installing}
              onClick={() => void openCode.install()}
            >
              {openCode.installing ? gt`Installing…` : gt`Install OpenCode`}
            </Button>
          ) : null}
          {ideavo.signedIn ? (
            <Button
              size="sm"
              variant="outline"
              disabled={signingOut}
              onClick={() => void signOut()}
            >
              {gt`Sign out`}
            </Button>
          ) : openCode.missing || remote ? null : (
            <Button
              size="sm"
              variant="outline"
              disabled={ideavo.starting}
              onClick={() => void ideavo.signIn()}
            >
              <IdeavoIcon aria-hidden />
              {ideavo.waiting ? gt`Sign in again` : gt`Sign in with Ideavo`}
            </Button>
          )}
        </div>
      }
    />
  );
}
