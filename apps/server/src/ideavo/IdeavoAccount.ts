import {
  IDEAVO_API_KEY_VARIABLE,
  IDEAVO_DRIVER_KIND,
  IDEAVO_PROVIDER_INSTANCE_ID,
  IdeavoSignInError,
  type IdeavoAccount as Account,
  type IdeavoAds,
  type IdeavoAdsRequest,
  type IdeavoSignIn,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
} from "@t3tools/contracts";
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
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as Settings from "../serverSettings.ts";
import { ideavoConfig } from "./config.ts";
import { resolveDeviceId } from "./deviceId.ts";

const SIGN_IN_LIFETIME = Duration.minutes(10);
const EXCHANGE_TIMEOUT = Duration.seconds(30);
const ADS_TIMEOUT = Duration.seconds(5);
const REQUEST_TIMEOUT = Duration.seconds(15);
const REFRESH_MARGIN_MS = 60_000;
const ADS_PLACEMENTS = [{ placement: "below_response", placement_id: "core_chat" }];
const MAX_PENDING = 16;
const ACCOUNT_SECRET = "ideavo-account";
const OPENCODE_CONFIG_VARIABLE = "OPENCODE_CONFIG_CONTENT";

const AdsResponse = Schema.Struct({ data: Schema.Array(Schema.Unknown) });

const IssuedKey = Schema.Struct({
  data: Schema.Struct({
    key: Schema.String,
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
  Schema.fromJsonString(Schema.Struct({ exp: Schema.Number })),
);

function tokenExpiry(token: string): number {
  const payload = Buffer.from(token.split(".")[1] ?? "", "base64url").toString("utf8");
  return Option.getOrElse(
    Option.map(decodeTokenClaims(payload), (claims) => claims.exp * 1000),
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

function toOpenCodeConfig({ ideavo }: typeof Catalog.Type, routerUrl: string) {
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
        settings: { baseURL: routerUrl },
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
  }
>()("t3/ideavo/IdeavoAccount") {}

const make = Effect.gen(function* () {
  const config = yield* ideavoConfig;
  const { port } = yield* ServerConfig.ServerConfig;
  const redirectUri = `http://127.0.0.1:${port}/api/ideavo/callback`;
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

  const currentKey = settings.getSettings.pipe(
    Effect.map(
      (current) =>
        current.providerInstances[IDEAVO_PROVIDER_INSTANCE_ID]?.environment?.find(
          (entry) => entry.name === IDEAVO_API_KEY_VARIABLE,
        )?.value,
    ),
    Effect.map((value) => (typeof value === "string" && value ? value : null)),
    Effect.orElseSucceed(() => null),
  );

  const revoke = Effect.fn("IdeavoAccount.revoke")(
    function* (key: string) {
      yield* send(
        HttpClientRequest.delete(`${config.serviceUrl}/api/core/api-key`).pipe(
          HttpClientRequest.setHeader("authorization", `Bearer ${key}`),
        ),
      );
    },
    Effect.timeoutOrElse({ duration: REQUEST_TIMEOUT, orElse: () => Effect.fail(unavailable()) }),
    Effect.catch((error) => Effect.logWarning("Ideavo key revoke failed", error)),
  );

  const fetchConfig = send(HttpClientRequest.get(`${config.modelsUrl}/api.json`)).pipe(
    Effect.flatMap(decode(Catalog)),
    Effect.map((catalog) => toOpenCodeConfig(catalog, config.routerUrl)),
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
    const existing = current?.environment?.find((entry) => entry.name === OPENCODE_CONFIG_VARIABLE);
    if (existing?.value !== next || current?.driver !== IDEAVO_DRIVER_KIND)
      yield* updateInstance({ config: next });
  }).pipe(Effect.mapError(unavailable), Effect.withSpan("IdeavoAccount.refreshModels"));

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
  const deviceIdContext =
    yield* Effect.context<Effect.Services<ReturnType<typeof resolveDeviceId>>>();
  const deviceId = yield* Effect.cached(
    Effect.flatMap(environment.getDescriptor, (descriptor) =>
      resolveDeviceId(descriptor.environmentId),
    ).pipe(Effect.provide(deviceIdContext)),
  );

  // One account change at a time, through saving the key and email, and no retries: overlapping
  // requests for this device could leave a replaced key cached as valid by the router.
  const finish = Effect.fn("IdeavoAccount.finish")(function* (state: string, code: string) {
    const entry = pending.get(state);
    pending.delete(state);
    if (!entry || entry.expiresAt <= (yield* Clock.currentTimeMillis))
      return yield* new IdeavoSignInError({ reason: "expired" });

    const descriptor = yield* environment.getDescriptor;
    const issued = yield* send(
      HttpClientRequest.post(`${config.serviceUrl}/api/core/token`).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          code,
          codeVerifier: entry.verifier,
          deviceId: yield* deviceId.pipe(Effect.mapError(unavailable)),
          deviceName: descriptor.label.slice(0, 100),
          platform: descriptor.platform.os,
          appVersion: descriptor.serverVersion,
        }),
      ),
    ).pipe(
      Effect.flatMap((response) => {
        if (response.status >= 400 && response.status < 500)
          return Effect.fail(new IdeavoSignInError({ reason: "rejected" }));
        if (response.status < 200 || response.status >= 300) return Effect.fail(unavailable());
        return decode(IssuedKey)(response);
      }),
      Effect.timeoutOrElse({
        duration: EXCHANGE_TIMEOUT,
        orElse: () => Effect.fail(unavailable()),
      }),
    );
    const { key, email, accessToken, refreshToken } = issued.data;

    yield* updateInstance({ config: yield* fetchConfig, key });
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
      const key = yield* currentKey;
      if (key) yield* revoke(key);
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

  const signOutDevice = Effect.fn("IdeavoAccount.signOutDevice")(
    function* (token: string) {
      const id = yield* deviceId;
      const response = yield* send(
        HttpClientRequest.delete(
          `${config.serviceUrl}/api/core/devices/${encodeURIComponent(id)}`,
        ).pipe(HttpClientRequest.setHeader("authorization", `Bearer ${token}`)),
      );
      return response.status >= 200 && response.status < 300;
    },
    Effect.timeoutOrElse({ duration: REQUEST_TIMEOUT, orElse: () => Effect.fail(unavailable()) }),
    Effect.catch((error) =>
      Effect.logWarning("Ideavo sign-out failed", error).pipe(Effect.as(false)),
    ),
  );

  const ads = Effect.fn("IdeavoAccount.ads")(function* (request: IdeavoAdsRequest) {
    const token = yield* accessToken;
    if (Option.isNone(token)) return { ads: [] };
    const received = yield* send(
      HttpClientRequest.post(`${config.serviceUrl}/api/core/contextual`).pipe(
        HttpClientRequest.setHeader("authorization", `Bearer ${token.value}`),
        HttpClientRequest.bodyJsonUnsafe({
          messages: request.messages,
          gravity_context: request.gravityContext,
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
    const signedOut = Option.isSome(token) && (yield* signOutDevice(token.value));
    const key = yield* currentKey;
    if (!signedOut && key) yield* revoke(key);
    yield* forget;
  }).pipe(exchanges.withPermits(1), Effect.withSpan("IdeavoAccount.signOut"));

  return IdeavoAccount.of({ account, start, finish, cancel, isPending, ads, signOut });
});

export const layer = Layer.effect(IdeavoAccount, make);
