import * as Schema from "effect/Schema";

import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";

export const IDEAVO_DRIVER_KIND = ProviderDriverKind.make("ideavo");
export const IDEAVO_PROVIDER_INSTANCE_ID = ProviderInstanceId.make("ideavo");
export const IDEAVO_API_KEY_VARIABLE = "IDEAVO_API_KEY";

export const IdeavoSignInRequest = Schema.Struct({
  returnUrl: Schema.NullOr(Schema.String.check(Schema.isMaxLength(2048))),
});
export const IdeavoSignIn = Schema.Struct({
  authorizationUrl: Schema.String,
  state: Schema.String,
});
export type IdeavoSignIn = typeof IdeavoSignIn.Type;
export const IdeavoSignInStatusRequest = Schema.Struct({
  state: Schema.String.check(Schema.isMaxLength(256)),
});
export const IdeavoSignInStatus = Schema.Struct({ pending: Schema.Boolean });
export const IdeavoAccount = Schema.Struct({ email: Schema.NullOr(Schema.String) });
export type IdeavoAccount = typeof IdeavoAccount.Type;

export class IdeavoSignInError extends Schema.TaggedError<IdeavoSignInError>()(
  "IdeavoSignInError",
  { reason: Schema.Literals(["expired", "rejected", "unavailable"]) },
  { httpApiStatus: 422 },
) {
  override get message() {
    switch (this.reason) {
      case "expired":
        return "This Ideavo sign-in expired. Sign in again.";
      case "rejected":
        return "Ideavo didn’t accept this sign-in. Sign in again.";
      case "unavailable":
        return "Couldn’t reach Ideavo. Try again.";
    }
  }
}
