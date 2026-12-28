import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpMethod from "effect/http/HttpMethod";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import { requestUrl } from "../requestUrl.ts";
import { ideavoConfig } from "./config.ts";
import * as IdeavoAccount from "./IdeavoAccount.ts";

const FORWARDED_REQUEST_HEADERS = ["content-type", "accept", "x-ideavo-session-id"];
const DROPPED_RESPONSE_HEADERS = new Set([
  "content-encoding",
  "content-length",
  "transfer-encoding",
  "connection",
  "set-cookie",
]);

const matchesSecret = (header: string | undefined, secret: string) => {
  const given = header?.replace(/^Bearer /, "") ?? "";
  if (given.length !== secret.length) return false;
  let difference = 0;
  for (let index = 0; index < secret.length; index++) {
    difference |= given.charCodeAt(index) ^ secret.charCodeAt(index);
  }
  return difference === 0;
};

const makeHandler = Effect.fn("IdeavoRouterProxy.handle")(
  function* (account: typeof IdeavoAccount.IdeavoAccount.Service, routerUrl: string) {
    const request = yield* HttpServerRequest.HttpServerRequest;
    if (!matchesSecret(request.headers.authorization, account.routerSecret)) {
      return HttpServerResponse.text("Unauthorized", { status: 401 });
    }
    const url = requestUrl(request);
    const method = request.method;
    if (Option.isNone(url) || !HttpMethod.isHttpMethod(method)) {
      return HttpServerResponse.text("Bad Request", { status: 400 });
    }
    const path = url.value.pathname.slice(IdeavoAccount.ROUTER_PROXY_PATH.length);
    const upstreamUrl = `${routerUrl}${path}${url.value.search}`;
    const body = method === "GET" || method === "HEAD" ? undefined : yield* request.arrayBuffer;
    const headers: Record<string, string> = {};
    for (const name of FORWARDED_REQUEST_HEADERS) {
      const value = request.headers[name];
      if (value !== undefined) headers[name] = value;
    }
    const httpClient = HttpClient.withScope(yield* HttpClient.HttpClient);

    const forward = (token: string) =>
      httpClient.execute(
        HttpClientRequest.make(method)(upstreamUrl).pipe(
          HttpClientRequest.setHeaders({ ...headers, authorization: `Bearer ${token}` }),
          body === undefined
            ? (self) => self
            : HttpClientRequest.bodyUint8Array(new Uint8Array(body), headers["content-type"]),
        ),
      );

    const token = yield* account.routerToken(false);
    if (Option.isNone(token)) {
      return HttpServerResponse.text("Sign in to Ideavo in Core", { status: 401 });
    }
    let response = yield* forward(token.value);
    if (response.status === 401) {
      const refreshed = yield* account.routerToken(true);
      if (Option.isNone(refreshed)) {
        return HttpServerResponse.text("Sign in to Ideavo in Core", { status: 401 });
      }
      response = yield* forward(refreshed.value);
    }

    const responseHeaders: Record<string, string> = {};
    for (const [name, value] of Object.entries(response.headers)) {
      if (!DROPPED_RESPONSE_HEADERS.has(name) && value !== undefined) responseHeaders[name] = value;
    }
    responseHeaders["cache-control"] = "no-store, no-transform";
    return HttpServerResponse.stream(response.stream, {
      status: response.status,
      headers: responseHeaders,
      ...(responseHeaders["content-type"] ? { contentType: responseHeaders["content-type"] } : {}),
    });
  },
  Effect.catch((error) =>
    Effect.logWarning("Ideavo router proxy failed", error).pipe(
      Effect.as(HttpServerResponse.text("Ideavo is unavailable", { status: 502 })),
    ),
  ),
);

export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const account = yield* IdeavoAccount.IdeavoAccount;
    const { routerUrl } = yield* ideavoConfig;
    return HttpRouter.add(
      "*",
      `${IdeavoAccount.ROUTER_PROXY_PATH}/*`,
      makeHandler(account, routerUrl),
    );
  }),
);
