import { T } from "gt-react";

import { PRIVACY_POLICY_URL, TERMS_OF_SERVICE_URL } from "../legalLinks";

export function IdeavoTermsNotice() {
  return (
    <T>
      By signing in, you agree to Ideavo&apos;s{" "}
      <a
        className="underline"
        href={TERMS_OF_SERVICE_URL}
        target="_blank"
        rel="noreferrer noopener"
      >
        Terms of Service
      </a>{" "}
      and{" "}
      <a className="underline" href={PRIVACY_POLICY_URL} target="_blank" rel="noreferrer noopener">
        Privacy Policy
      </a>
      .
    </T>
  );
}
