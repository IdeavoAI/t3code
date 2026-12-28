import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { makeHandler } from "./routerProxy.ts";

const SECRET = "launch-secret";
const ROUTER_URL = "https://router.example/v1";

const relay = (options: {
  readonly remoteAddress?: string;
  readonly headers?: Record<string, string>;
  readonly tokens?: ReadonlyArray<string | undefined>;
  readonly upstreamStatuses?: ReadonlyArray<number>;
}) =>
  Effect.gen(function* () {
    const tokens = [...(options.tokens ?? ["token-1"])];
    const statuses = [...(options.upstreamStatuses ?? [200])];
    const refreshes: Array<boolean> = [];
    const forwarded: Array<HttpClientRequest.HttpClientRequest> = [];
    const source = Object.assign(
      new Request("http://127.0.0.1/api/ideavo/router/chat/completions?stream=true", {
        method: "POST",
        headers: {
          authorization: `Bearer ${SECRET}`,
          "content-type": "application/json",
          ...options.headers,
        },
        body: "{}",
      }),
      { socket: { remoteAddress: options.remoteAddress ?? "127.0.0.1" } },
    );
    const response = yield* makeHandler(
      {
        routerSecret: SECRET,
        routerToken: (refresh) =>
          Effect.sync(() => {
            refreshes.push(refresh);
            return Option.fromUndefinedOr(tokens.shift());
          }),
      },
      ROUTER_URL,
    ).pipe(
      Effect.provideService(HttpServerRequest.HttpServerRequest, HttpServerRequest.fromWeb(source)),
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.sync(() => {
            forwarded.push(request);
            return HttpClientResponse.fromWeb(
              request,
              new Response("upstream", { status: statuses.shift() ?? 200 }),
            );
          }),
        ),
      ),
      Effect.scoped,
    );
    return {
      status: response.status,
      body: HttpServerResponse.toWeb(response),
      refreshes,
      forwarded: forwarded.map((request) => ({
        url: request.url,
        authorization: request.headers.authorization,
      })),
    };
  });

describe("IdeavoRouterProxy", () => {
  it.effect("forwards local requests with the account token, keeping path and query", () =>
    Effect.gen(function* () {
      const result = yield* relay({ remoteAddress: "::ffff:127.0.0.1" });
      expect(result.status).toBe(200);
      expect(yield* Effect.promise(() => result.body.text())).toBe("upstream");
      expect(result.refreshes).toEqual([false]);
      expect(result.forwarded).toEqual([
        {
          url: `${ROUTER_URL}/chat/completions?stream=true`,
          authorization: "Bearer token-1",
        },
      ]);
    }),
  );

  it.effect.each([
    { name: "a non-loopback peer", remoteAddress: "192.168.1.20", headers: {} },
    { name: "x-forwarded-for", headers: { "x-forwarded-for": "203.0.113.7" } },
    { name: "forwarded", headers: { forwarded: "for=203.0.113.7" } },
    { name: "cf-ray", headers: { "cf-ray": "8a1b2c3d4e5f-SJC" } },
  ])("refuses $name with 403", ({ remoteAddress, headers }) =>
    Effect.gen(function* () {
      const result = yield* relay({ ...(remoteAddress ? { remoteAddress } : {}), headers });
      expect(result.status).toBe(403);
      expect(result.refreshes).toEqual([]);
      expect(result.forwarded).toEqual([]);
    }),
  );

  it.effect.each([
    { name: "a wrong secret", authorization: "Bearer not-the-secret" },
    { name: "a missing secret", authorization: "" },
  ])("rejects $name with 401 without forwarding", ({ authorization }) =>
    Effect.gen(function* () {
      const result = yield* relay({ headers: { authorization } });
      expect(result.status).toBe(401);
      expect(result.refreshes).toEqual([]);
      expect(result.forwarded).toEqual([]);
    }),
  );

  it.effect("refreshes the token and retries once when the router answers 401", () =>
    Effect.gen(function* () {
      const result = yield* relay({
        tokens: ["stale", "fresh"],
        upstreamStatuses: [401, 401],
      });
      expect(result.status).toBe(401);
      expect(result.refreshes).toEqual([false, true]);
      expect(result.forwarded.map((request) => request.authorization)).toEqual([
        "Bearer stale",
        "Bearer fresh",
      ]);
    }),
  );

  it.effect("asks to sign in when there is no token", () =>
    Effect.gen(function* () {
      const result = yield* relay({ tokens: [] });
      expect(result.status).toBe(401);
      expect(yield* Effect.promise(() => result.body.text())).toBe("Sign in to Ideavo in Core");
      expect(result.forwarded).toEqual([]);
    }),
  );
});
