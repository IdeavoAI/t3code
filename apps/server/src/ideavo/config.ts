import * as Config from "effect/Config";
import * as Effect from "effect/Effect";

import * as ServerConfig from "../config.ts";

const PRODUCTION = {
  serviceUrl: "https://api.ideavo.ai",
  routerUrl: "https://pulse.ideavo.ai/v1",
  webUrl: "https://ideavo.ai",
};

const DEVELOPMENT = {
  serviceUrl: "http://localhost:3001",
  routerUrl: "http://localhost:4001/v1",
  webUrl: "http://localhost:8081",
};

export const ideavoConfig = Effect.gen(function* () {
  const { devUrl } = yield* ServerConfig.ServerConfig;
  const defaults = devUrl === undefined ? PRODUCTION : DEVELOPMENT;
  const urls = yield* Config.all({
    serviceUrl: Config.String("IDEAVO_SERVICE_URL").pipe(Config.withDefault(defaults.serviceUrl)),
    routerUrl: Config.String("IDEAVO_ROUTER_URL").pipe(Config.withDefault(defaults.routerUrl)),
    modelsUrl: Config.String("IDEAVO_MODELS_URL").pipe(
      Config.withDefault("https://models.ideavo.ai"),
    ),
    webUrl: Config.String("IDEAVO_WEB_URL").pipe(Config.withDefault(defaults.webUrl)),
  });
  // Like the Ideavo web app, dev builds ask Gravity for test ads.
  return { ...urls, adsTest: devUrl !== undefined };
});
