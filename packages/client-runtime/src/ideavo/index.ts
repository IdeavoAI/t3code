import { type IdeavoAdsRequest } from "@t3tools/contracts/ideavo";
import * as Effect from "effect/Effect";

import * as RemoteEnvironmentAuthorization from "../authorization/service.ts";
import type { PreparedConnection } from "../connection/model.ts";
import * as ManagedRelay from "../relay/managedRelay.ts";
import {
  type makeEnvironmentHttpApiGroupClient,
  type makeEnvironmentHttpApiUrlBuilder,
} from "../rpc/http.ts";
import { executeAuthenticatedEnvironmentHttpRequest } from "../state/environmentHttpAuth.ts";

type IdeavoClient = Effect.Success<ReturnType<typeof makeEnvironmentHttpApiGroupClient<"ideavo">>>;

const request = Effect.fn("clientRuntime.ideavo.environmentRequest")(function* <A, E>(input: {
  readonly prepared: PreparedConnection;
  readonly method: "GET" | "POST";
  readonly path: (urls: ReturnType<typeof makeEnvironmentHttpApiUrlBuilder>["ideavo"]) => string;
  readonly run: (input: {
    readonly client: IdeavoClient;
    readonly headers: { readonly authorization?: string; readonly dpop?: string };
  }) => Effect.Effect<A, E>;
}) {
  return yield* executeAuthenticatedEnvironmentHttpRequest({
    group: "ideavo",
    prepared: input.prepared,
    signer: yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner),
    remoteAuthorization: yield* Effect.serviceOption(
      RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
    ),
    method: input.method,
    url: input.path,
    timeoutMs: 30_000,
    requestInit: { redirect: "error" },
    request: input.run,
  });
});

export const getIdeavoAccount = (prepared: PreparedConnection) =>
  request({
    prepared,
    method: "GET",
    path: (urls) => urls.account(),
    run: ({ client, headers }) => client.account({ headers }),
  });

export const startIdeavoSignIn = (prepared: PreparedConnection, returnUrl: string | null) =>
  request({
    prepared,
    method: "POST",
    path: (urls) => urls.startSignIn(),
    run: ({ client, headers }) => client.startSignIn({ headers, payload: { returnUrl } }),
  });

export const getIdeavoSignInStatus = (prepared: PreparedConnection, state: string) =>
  request({
    prepared,
    method: "POST",
    path: (urls) => urls.signInStatus(),
    run: ({ client, headers }) => client.signInStatus({ headers, payload: { state } }),
  });

export const getIdeavoAds = (prepared: PreparedConnection, payload: IdeavoAdsRequest) =>
  request({
    prepared,
    method: "POST",
    path: (urls) => urls.ads(),
    run: ({ client, headers }) => client.ads({ headers, payload }),
  });

export const signOutOfIdeavo = (prepared: PreparedConnection) =>
  request({
    prepared,
    method: "POST",
    path: (urls) => urls.signOut(),
    run: ({ client, headers }) => client.signOut({ headers }),
  });
