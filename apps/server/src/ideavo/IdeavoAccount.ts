import {
  IDEAVO_API_KEY_VARIABLE,
  IDEAVO_DRIVER_KIND,
  IDEAVO_PROVIDER_INSTANCE_ID,
  IdeavoSignInError,
  type IdeavoAccount as Account,
  type IdeavoAds,
  type IdeavoAdsRequest,
  type IdeavoSignIn,
} from "@t3tools/contracts/ideavo";
import {
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
} from "@t3tools/contracts/providerInstance";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Base64Url from "effect/encoding/Base64Url";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Settings from "../serverSettings.ts";
import { ideavoConfig } from "./config.ts";

const SIGN_IN_LIFETIME = Duration.minutes(10);
const EXCHANGE_TIMEOUT = Duration.seconds(30);
const ADS_TIMEOUT = Duration.seconds(5);
const REQUEST_TIMEOUT = Duration.seconds(15);
const REFRESH_MARGIN_MS = 60_000;
const ADS_PLACEMENTS = [{ placement: "below_response", placement_id: "core-chat" }];
const MAX_PENDING = 16;
const ACCOUNT_SECRET = "ideavo-account";
// Earlier builds saved the relay secret; it is now made fresh each launch.
const LEGACY_ROUTER_SECRET = "ideavo-router-proxy";
export const ROUTER_PROXY_PATH = "/api/ideavo/router";
const OPENCODE_CONFIG_VARIABLE = "OPENCODE_CONFIG_CONTENT";

const AdsResponse = Schema.Struct({ data: Schema.Array(Schema.Unknown) });

const IssuedSession = Schema.Struct({
  data: Schema.Struct({
    email: Schema.String,
    accessToken: Schema.String,
    refreshToken: Schema.String,
  }),
});

const RefreshedSession = Schema.Struct({
  data: Schema.Struct({ accessToken: Schema.String, refreshToken: Schema.String }),
});

const StoredAccount = Schema.Struct({ email: Schema.String, refreshToken: Schema.String });
const decodeStoredAccount = Schema.decodeUnknownOption(Schema.fromJsonString(StoredAccount));
const encodeStoredAccount = Schema.encodeSync(Schema.fromJsonString(StoredAccount));
const decodeTokenClaims = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ exp: Schema.Number, sub: Schema.String })),
);

const tokenClaims = (token: string) =>
  decodeTokenClaims(Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8"));

function tokenExpiry(token: string): number {
  return Option.getOrElse(
    Option.map(tokenClaims(token), (claims) => claims.exp * 1000),
    () => 0,
  );
}

const CatalogModel = Schema.Struct({
  name: Schema.String,
  family: Schema.optional(Schema.String),
  release_date: Schema.optional(Schema.String),
  tool_call: Schema.optional(Schema.Boolean),
  temperature: Schema.optional(Schema.Boolean),
  reasoning: Schema.optional(Schema.Boolean),
  reasoning_options: Schema.optional(
    Schema.Array(Schema.Struct({ type: Schema.String, values: Schema.Array(Schema.String) })),
  ),
  modalities: Schema.optional(
    Schema.Struct({ input: Schema.Array(Schema.String), output: Schema.Array(Schema.String) }),
  ),
  limit: Schema.optional(Schema.Struct({ context: Schema.Number, output: Schema.Number })),
  cost: Schema.optional(
    Schema.Struct({
      input: Schema.Number,
      output: Schema.Number,
      cache_read: Schema.optional(Schema.Number),
      cache_write: Schema.optional(Schema.Number),
    }),
  ),
});
const Catalog = Schema.Struct({
  ideavo: Schema.Struct({
    name: Schema.String,
    env: Schema.Array(Schema.String),
    models: Schema.Record(Schema.String, CatalogModel),
  }),
});

function toOpenCodeConfig({ ideavo }: typeof Catalog.Type, baseURL: string) {
  const model = (entry: typeof CatalogModel.Type) => ({
    name: entry.name,
    family: entry.family,
    releaseDate: entry.release_date,
    capabilities: {
      tools: entry.tool_call === true,
      temperature: entry.temperature === true,
      input: entry.modalities?.input,
      output: entry.modalities?.output,
      reasoning: entry.reasoning
        ? {
            supported: true,
            effort: entry.reasoning_options?.find((option) => option.type === "effort")?.values,
          }
        : { supported: false },
    },
    limit: entry.limit,
    cost: entry.cost && {
      input: entry.cost.input,
      output: entry.cost.output,
      cache: { read: entry.cost.cache_read, write: entry.cost.cache_write },
    },
  });
  return JSON.stringify({
    providers: {
      ideavo: {
        name: ideavo.name,
        env: ideavo.env,
        package: "@opencode/ai/providers/openai-compatible",
        settings: { baseURL },
        models: Object.fromEntries(
          Object.entries(ideavo.models).map(([id, entry]) => [id, model(entry)]),
        ),
      },
    },
    policies: [
      { action: "provider.use", resource: "*", effect: "deny" },
      { action: "provider.use", resource: "ideavo", effect: "allow" },
    ],
  });
}

function withVariable(
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable>,
  name: string,
  variable: { readonly value: string; readonly sensitive: boolean } | null,
): ReadonlyArray<ProviderInstanceEnvironmentVariable> {
  return [
    ...environment.filter((entry) => entry.name !== name),
    ...(variable ? [{ name, ...variable }] : []),
  ];
}

export class IdeavoAccount extends Context.Service<
  IdeavoAccount,
  {
    readonly account: Effect.Effect<Account>;
    readonly start: (returnUrl: string | undefined) => Effect.Effect<IdeavoSignIn>;
    readonly finish: (
      state: string,
      code: string,
    ) => Effect.Effect<string | undefined, IdeavoSignInError>;
    readonly cancel: (state: string) => Effect.Effect<string | undefined>;
    readonly isPending: (state: string) => Effect.Effect<boolean>;
    readonly ads: (
      request: IdeavoAdsRequest,
    ) => Effect.Effect<typeof IdeavoAds.Type, IdeavoSignInError>;
    readonly signOut: Effect.Effect<void, IdeavoSignInError>;
    readonly routerSecret: string;
    readonly routerToken: (
      refresh: boolean,
    ) => Effect.Effect<Option.Option<string>, IdeavoSignInError>;
  }
>()("t3/ideavo/IdeavoAccount") {}

const make = Effect.gen(function* () {
  const config = yield* ideavoConfig;
  const { port } = yield* ServerConfig.ServerConfig;
  const redirectUri = `http://127.0.0.1:${port}/api/ideavo/callback`;
  const proxyUrl = `http://127.0.0.1:${port}${ROUTER_PROXY_PATH}`;
  const http = yield* HttpClient.HttpClient;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const settings = yield* Settings.ServerSettingsService;
  const environment = yield* ServerEnvironment.ServerEnvironment;
  const pending = new Map<
    string,
    {
      readonly verifier: string;
      readonly returnUrl: string | undefined;
      readonly expiresAt: number;
    }
  >();
  const token = (size: number) => random.randomBytes(size).pipe(Effect.map(Base64Url.encode));
  const unavailable = () => new IdeavoSignInError({ reason: "unavailable" });
  // A copied secret stops working once Core restarts.
  const routerSecret = yield* token(32);
  yield* secrets.remove(LEGACY_ROUTER_SECRET).pipe(Effect.ignore);

  const send = (request: HttpClientRequest.HttpClientRequest) =>
    http
      .execute(request)
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.mapError(unavailable),
      );
  const decode =
    <S extends Schema.Top>(schema: S) =>
    (response: HttpClientResponse.HttpClientResponse) =>
      HttpClientResponse.schemaBodyJson(schema)(response).pipe(Effect.mapError(unavailable));

  let access: { readonly token: string; readonly expiresAt: number } | null = null;

  const readAccount = secrets.get(ACCOUNT_SECRET).pipe(
    Effect.map(Option.flatMap((bytes) => decodeStoredAccount(new TextDecoder().decode(bytes)))),
    Effect.orElseSucceed(() => Option.none<typeof StoredAccount.Type>()),
  );

  const saveAccount = (stored: typeof StoredAccount.Type) =>
    secrets
      .set(ACCOUNT_SECRET, new TextEncoder().encode(encodeStoredAccount(stored)))
      .pipe(Effect.mapError(unavailable));

  const fetchConfig = send(HttpClientRequest.get(`${config.modelsUrl}/api.json`)).pipe(
    Effect.flatMap(decode(Catalog)),
    Effect.map((catalog) => toOpenCodeConfig(catalog, proxyUrl)),
    Effect.timeoutOrElse({ duration: REQUEST_TIMEOUT, orElse: () => Effect.fail(unavailable()) }),
  );

  const updateInstance = Effect.fn("IdeavoAccount.updateInstance")(function* (change: {
    readonly config?: string;
    readonly key?: string | null;
  }) {
    const current = (yield* settings.getSettings).providerInstances[IDEAVO_PROVIDER_INSTANCE_ID];
    let environment = current?.environment ?? [];
    if (change.config !== undefined)
      environment = withVariable(environment, OPENCODE_CONFIG_VARIABLE, {
        value: change.config,
        sensitive: false,
      });
    if (change.key !== undefined)
      environment = withVariable(
        environment,
        IDEAVO_API_KEY_VARIABLE,
        change.key === null ? null : { value: change.key, sensitive: true },
      );
    const instance: ProviderInstanceConfig = {
      displayName: "Ideavo",
      enabled: true,
      ...current,
      driver: IDEAVO_DRIVER_KIND,
      environment,
    };
    yield* settings.updateProviderInstance({
      operation: "upsert",
      instanceId: IDEAVO_PROVIDER_INSTANCE_ID,
      instance,
    });
  }, Effect.mapError(unavailable));

  const refreshModels = Effect.gen(function* () {
    const next = yield* fetchConfig;
    const current = (yield* settings.getSettings).providerInstances[IDEAVO_PROVIDER_INSTANCE_ID];
    const variable = (name: string) => current?.environment?.find((entry) => entry.name === name);
    if (
      variable(OPENCODE_CONFIG_VARIABLE)?.value !== next ||
      current?.driver !== IDEAVO_DRIVER_KIND
    )
      yield* updateInstance({ config: next });
  }).pipe(Effect.mapError(unavailable), Effect.withSpan("IdeavoAccount.refreshModels"));

  // A signed-in install still holds the last launch's secret; swap it before OpenCode needs it.
  const signedInKey = (yield* settings.getSettings.pipe(
    Effect.orElseSucceed(() => null),
  ))?.providerInstances[IDEAVO_PROVIDER_INSTANCE_ID]?.environment?.find(
    (entry) => entry.name === IDEAVO_API_KEY_VARIABLE,
  );
  if (signedInKey !== undefined && signedInKey.value !== routerSecret) {
    yield* updateInstance({ key: routerSecret }).pipe(
      Effect.catch((error) => Effect.logWarning("Ideavo relay secret update failed", error)),
    );
  }

  yield* refreshModels.pipe(
    Effect.catch((error) => Effect.logWarning("Ideavo models refresh failed", error)),
    Effect.forkScoped,
  );

  const start = Effect.fn("IdeavoAccount.start")(function* (returnUrl: string | undefined) {
    const now = yield* Clock.currentTimeMillis;
    for (const [state, entry] of pending) if (entry.expiresAt <= now) pending.delete(state);
    while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!);
    const state = yield* token(32);
    const verifier = yield* token(64);
    const challenge = Base64Url.encode(
      yield* digest.digest(Digest.sha256, new TextEncoder().encode(verifier)),
    );
    pending.set(state, {
      verifier,
      returnUrl,
      expiresAt: now + Duration.toMillis(SIGN_IN_LIFETIME),
    });
    const descriptor = yield* environment.getDescriptor;
    const url = new URL("/core/authorize", config.webUrl);
    url.search = new URLSearchParams({
      redirect_uri: redirectUri,
      state,
      code_challenge: challenge,
      device_name: descriptor.label.slice(0, 100),
    }).toString();
    return { authorizationUrl: url.toString(), state };
  });

  const exchanges = yield* Semaphore.make(1);

  const finish = Effect.fn("IdeavoAccount.finish")(function* (state: string, code: string) {
    const entry = pending.get(state);
    pending.delete(state);
    if (!entry || entry.expiresAt <= (yield* Clock.currentTimeMillis))
      return yield* new IdeavoSignInError({ reason: "expired" });

    const issued = yield* send(
      HttpClientRequest.post(`${config.serviceUrl}/api/core/token`).pipe(
        HttpClientRequest.bodyJsonUnsafe({ code, codeVerifier: entry.verifier }),
      ),
    ).pipe(
      Effect.flatMap((response) => {
        if (response.status >= 400 && response.status < 500)
          return Effect.fail(new IdeavoSignInError({ reason: "rejected" }));
        if (response.status < 200 || response.status >= 300) return Effect.fail(unavailable());
        return decode(IssuedSession)(response);
      }),
      Effect.timeoutOrElse({
        duration: EXCHANGE_TIMEOUT,
        orElse: () => Effect.fail(unavailable()),
      }),
    );
    const { email, accessToken, refreshToken } = issued.data;

    yield* updateInstance({ config: yield* fetchConfig, key: routerSecret });
    yield* saveAccount({ email, refreshToken });
    access = { token: accessToken, expiresAt: tokenExpiry(accessToken) };
    return entry.returnUrl;
  }, exchanges.withPermits(1));

  const cancel = Effect.fn("IdeavoAccount.cancel")(function* (state: string) {
    const entry = pending.get(state);
    pending.delete(state);
    if (!entry || entry.expiresAt <= (yield* Clock.currentTimeMillis)) return undefined;
    return entry.returnUrl;
  });

  const isPending = (state: string) =>
    Effect.map(Clock.currentTimeMillis, (now) => (pending.get(state)?.expiresAt ?? 0) > now);

  const forget = Effect.gen(function* () {
    access = null;
    yield* updateInstance({ key: null });
    yield* secrets.remove(ACCOUNT_SECRET).pipe(Effect.mapError(unavailable));
  });

  const sessionToken = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    if (access && access.expiresAt - REFRESH_MARGIN_MS > now) return Option.some(access.token);
    const stored = yield* readAccount;
    if (Option.isNone(stored)) return Option.none<string>();
    const refreshed = yield* send(
      HttpClientRequest.post(`${config.serviceUrl}/api/auth/refresh`).pipe(
        HttpClientRequest.bodyJsonUnsafe({ refreshToken: stored.value.refreshToken }),
      ),
    ).pipe(
      Effect.flatMap((response) => {
        if (response.status === 401) return Effect.succeedNone;
        if (response.status < 200 || response.status >= 300) return Effect.fail(unavailable());
        return Effect.asSome(decode(RefreshedSession)(response));
      }),
      Effect.timeoutOrElse({ duration: REQUEST_TIMEOUT, orElse: () => Effect.fail(unavailable()) }),
    );
    if (Option.isNone(refreshed)) {
      yield* forget;
      return Option.none<string>();
    }
    const { accessToken, refreshToken } = refreshed.value.data;
    yield* saveAccount({ email: stored.value.email, refreshToken });
    access = { token: accessToken, expiresAt: tokenExpiry(accessToken) };
    return Option.some(accessToken);
  }).pipe(Effect.uninterruptible);

  // WorkOS refresh tokens are single-use: refresh one at a time and save the new one first.
  const accessToken = sessionToken.pipe(exchanges.withPermits(1));

  yield* accessToken.pipe(
    Effect.catch((error) => Effect.logWarning("Ideavo session refresh failed", error)),
    Effect.forkScoped,
  );

  const endSession = Effect.fn("IdeavoAccount.endSession")(
    function* (token: string) {
      yield* send(
        HttpClientRequest.post(`${config.serviceUrl}/api/auth/sign-out`).pipe(
          HttpClientRequest.setHeader("authorization", `Bearer ${token}`),
        ),
      );
    },
    Effect.timeoutOrElse({ duration: REQUEST_TIMEOUT, orElse: () => Effect.fail(unavailable()) }),
    Effect.catch((error) => Effect.logWarning("Ideavo sign-out failed", error)),
  );

  const ads = Effect.fn("IdeavoAccount.ads")(function* (request: IdeavoAdsRequest) {
    const token = yield* accessToken;
    const stored = yield* readAccount;
    const claims = Option.flatMap(token, tokenClaims);
    if (Option.isNone(token) || Option.isNone(stored) || Option.isNone(claims)) return { ads: [] };
    const hashedEmail = Buffer.from(
      yield* digest.digest(
        Digest.sha256,
        new TextEncoder().encode(stored.value.email.trim().toLowerCase()),
      ),
    ).toString("hex");
    const gravityUser = request.gravityContext.user;
    const received = yield* send(
      HttpClientRequest.post(`${config.serviceUrl}/api/ad/gravity/contextual`).pipe(
        HttpClientRequest.setHeader("authorization", `Bearer ${token.value}`),
        HttpClientRequest.bodyJsonUnsafe({
          messages: request.messages,
          gravity_context: {
            ...request.gravityContext,
            user: {
              ...(typeof gravityUser === "object" ? gravityUser : {}),
              id: claims.value.sub,
              hashed_email: hashedEmail,
            },
          },
          placements: ADS_PLACEMENTS,
          testAd: config.adsTest,
        }),
      ),
    ).pipe(
      Effect.flatMap((response) => {
        if (response.status === 401) access = null;
        if (response.status < 200 || response.status >= 300) return Effect.fail(unavailable());
        return decode(AdsResponse)(response);
      }),
      Effect.timeoutOrElse({ duration: ADS_TIMEOUT, orElse: () => Effect.fail(unavailable()) }),
    );
    return { ads: received.data };
  });

  const account = Effect.map(readAccount, (stored) => ({
    email: Option.getOrNull(Option.map(stored, (value) => value.email)),
  }));

  const signOut = Effect.gen(function* () {
    const token = yield* sessionToken.pipe(Effect.orElseSucceed(() => Option.none<string>()));
    if (Option.isSome(token)) yield* endSession(token.value);
    yield* forget;
  }).pipe(exchanges.withPermits(1), Effect.withSpan("IdeavoAccount.signOut"));

  const routerToken = (refresh: boolean) =>
    Effect.suspend(() => {
      if (refresh) access = null;
      return accessToken;
    });

  return IdeavoAccount.of({
    account,
    start,
    finish,
    cancel,
    isPending,
    ads,
    signOut,
    routerSecret,
    routerToken,
  });
});

export const layer = Layer.effect(IdeavoAccount, make);
