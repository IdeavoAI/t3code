import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import * as Effect from "effect/Effect";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { annotateEnvironmentRequest, requireEnvironmentScope } from "../auth/http.ts";
import * as IdeavoAccount from "./IdeavoAccount.ts";
import { providerAuthReturnUrl } from "@t3tools/shared/providerAuthReturnUrl";

// The CSP allows only this exact script, by its hash.
const CLOSE_TAB_SCRIPT = "setTimeout(function(){window.close()},1500)";
const CLOSE_TAB_HASH = "scsKFf1cqgGjrcpQewB0Bu61NgDnvJG3xbogAqGThZ0=";

const SIGN_IN_PAGE_HEADERS = {
  "cache-control": "no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${CLOSE_TAB_HASH}'; frame-ancestors 'none'`,
};

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

type SignInOutcome = "connected" | "cancelled" | "expired" | "rejected" | "unavailable" | "missing";

const OUTCOMES: Record<SignInOutcome, { title: string; detail: string }> = {
  connected: {
    title: "Core is connected",
    detail: "Ideavo models are ready in Core’s model picker.",
  },
  cancelled: {
    title: "Sign-in cancelled",
    detail: "Core didn’t get access to your Ideavo account. You can close this tab.",
  },
  expired: {
    title: "This sign-in has expired",
    detail: "It already finished or took too long. Go back to Core and sign in again.",
  },
  rejected: {
    title: "Ideavo didn’t accept this sign-in",
    detail: "Go back to Core and sign in again.",
  },
  unavailable: {
    title: "Core couldn’t finish signing in",
    detail: "Core couldn’t reach Ideavo. Check your connection, then sign in again from Core.",
  },
  missing: {
    title: "Ideavo didn’t send a sign-in",
    detail: "Go back to Core and sign in again.",
  },
};

const IDEAVO_MARK =
  '<svg viewBox="0 0 641 641" fill="currentColor"><path d="M243 10H400V165H243ZM88 167H243L400 322V635H243V322ZM400 167L555 322H400Z"/></svg>';
const LAPTOP =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="5" width="16" height="11" rx="1.5"/><path d="M2 19h20"/></svg>';
const CHECK =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>';

function signInPage(outcome: SignInOutcome, destination: string | undefined) {
  const connected = outcome === "connected";
  const { title } = OUTCOMES[outcome];
  const appLink = destination && !/^https?:/iu.test(destination) ? destination : undefined;
  const link = appLink ? escapeHtml(appLink) : undefined;
  const detail = connected
    ? `${OUTCOMES.connected.detail} ${link ? "Taking you back to Core…" : "Return to Core. You can close this tab."}`
    : OUTCOMES[outcome].detail;
  const action = link
    ? `<a class="btn${connected ? "" : " secondary"}" href="${link}">Return to Core</a>`
    : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark"><title>${escapeHtml(title)}</title>${connected && link ? `<meta http-equiv="refresh" content="1;url=${link}">` : ""}<style>
:root{font-family:-apple-system,BlinkMacSystemFont,"Inter Variable","Segoe UI",system-ui,sans-serif;color-scheme:light dark;--bg:#fafafa;--card:#fff;--fg:#18181b;--muted:#71717a;--subtle:#a1a1aa;--line:#e4e4e7;--line-strong:#d4d4d8;--tile:#f4f4f5;--accent:#2563eb;--accent-soft:rgb(37 99 235/.14);--primary:#18181b;--primary-fg:#fafafa;--shadow:0 1px 2px rgb(0 0 0/.04),0 16px 40px -20px rgb(0 0 0/.16)}
@media(prefers-color-scheme:dark){:root{--bg:#09090b;--card:#141416;--fg:#fafafa;--muted:#a1a1aa;--subtle:#71717a;--line:#27272a;--line-strong:#3f3f46;--tile:rgb(39 39 42/.6);--accent:#4f8ef7;--accent-soft:rgb(79 142 247/.18);--primary:#fafafa;--primary-fg:#18181b;--shadow:0 1px 2px rgb(0 0 0/.4),0 20px 48px -24px rgb(0 0 0/.8)}}
*{box-sizing:border-box}body{margin:0;min-height:100svh;display:flex;justify-content:center;padding:72px 16px 48px;background:var(--bg);color:var(--fg);-webkit-font-smoothing:antialiased}
@media(min-width:640px){body{padding-top:14vh}}
::selection{background:var(--accent-soft)}
.wrap{width:100%;max-width:404px}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow);padding:20px 20px 24px}
@media(min-width:640px){.card{padding:24px 28px 28px}}
.head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;font-size:13px;color:var(--muted)}
.head b{font-size:15px;font-weight:600;letter-spacing:-.015em;color:var(--fg)}
.link{display:flex;align-items:center;justify-content:center;margin:28px 0 24px}
.link.off{opacity:.45;filter:grayscale(1)}
.tile{position:relative;width:48px;height:48px;border-radius:12px;display:grid;place-items:center;flex:none}
.ideavo{background:var(--accent);color:#fff}.ideavo svg{width:26px;height:26px}
.device{background:var(--tile);border:1px solid var(--line)}.device svg{width:24px;height:24px}
.joined .device{border-color:var(--accent);box-shadow:0 0 0 4px var(--accent-soft)}
.badge{position:absolute;right:-6px;bottom:-6px;width:20px;height:20px;border-radius:50%;background:var(--accent);color:#fff;display:grid;place-items:center;box-shadow:0 0 0 3px var(--card);animation:pop .45s cubic-bezier(.16,1,.3,1) .15s both}
.badge svg{width:11px;height:11px}
.wire{width:88px;height:12px;flex:none;margin:0 6px;overflow:visible}
.wire line{stroke-width:2;stroke-linecap:round}
.dash{stroke:var(--line-strong);stroke-dasharray:.01 7}
.solid{stroke:var(--accent)}
h1{margin:0;text-align:center;font-size:20px;line-height:1.25;font-weight:600;letter-spacing:-.02em;text-wrap:balance}
p{margin:8px auto 0;max-width:34ch;text-align:center;font-size:14px;line-height:1.6;color:var(--muted);text-wrap:pretty}
.btn{display:flex;align-items:center;justify-content:center;height:40px;margin-top:20px;border-radius:9px;border:1px solid var(--primary);background:var(--primary);color:var(--primary-fg);font-size:14px;font-weight:500;text-decoration:none}
.btn.secondary{background:var(--card);color:var(--fg);border-color:var(--line-strong)}
.btn:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.foot{margin:16px auto 0;font-size:12px;line-height:1.5;color:var(--subtle)}
@keyframes pop{from{transform:scale(0);opacity:0}}
@media(prefers-reduced-motion:reduce){.badge{animation:none}}
</style></head><body><main class="wrap"><div class="card"><div class="head"><b>Core</b><span>Sign in with Ideavo</span></div><div class="link ${connected ? "joined" : "off"}" aria-hidden="true"><div class="tile ideavo">${IDEAVO_MARK}</div><svg class="wire" viewBox="0 0 88 12"><line class="${connected ? "solid" : "dash"}" x1="2" y1="6" x2="86" y2="6"/></svg><div class="tile device">${LAPTOP}${connected ? `<span class="badge">${CHECK}</span>` : ""}</div></div><h1>${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p>${action}</div>${connected && link ? '<p class="foot">You can close this tab.</p>' : ""}</main>${connected ? `<script>${CLOSE_TAB_SCRIPT}</script>` : ""}</body></html>`;
}

export const ideavoHttpApiLayer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "ideavo",
  Effect.fnUntraced(function* (handlers) {
    const ideavo = yield* IdeavoAccount.IdeavoAccount;
    const guard = Effect.fnUntraced(function* (endpoint: string) {
      yield* annotateEnvironmentRequest(endpoint);
      yield* requireEnvironmentScope(AuthProvidersManageScope);
    });
    return handlers
      .handle(
        "account",
        Effect.fn("environment.ideavo.account")(function* (args) {
          yield* guard(args.endpoint.name);
          return yield* ideavo.account;
        }),
      )
      .handle(
        "startSignIn",
        Effect.fn("environment.ideavo.startSignIn")(function* (args) {
          yield* guard(args.endpoint.name);
          return yield* ideavo.start(providerAuthReturnUrl(args.payload.returnUrl ?? undefined));
        }),
      )
      .handle(
        "signInStatus",
        Effect.fn("environment.ideavo.signInStatus")(function* (args) {
          yield* guard(args.endpoint.name);
          return { pending: yield* ideavo.isPending(args.payload.state) };
        }),
      )
      .handle(
        "ads",
        Effect.fn("environment.ideavo.ads")(function* (args) {
          yield* guard(args.endpoint.name);
          return yield* ideavo.ads(args.payload);
        }),
      )
      .handle(
        "signOut",
        Effect.fn("environment.ideavo.signOut")(function* (args) {
          yield* guard(args.endpoint.name);
          yield* ideavo.signOut;
        }),
      )
      .handleRaw(
        "callback",
        Effect.fn("environment.ideavo.callback")(function* ({ request }) {
          const url = new URL(request.url, "http://localhost");
          const state = url.searchParams.get("state");
          const code = url.searchParams.get("code");
          const respond = (outcome: SignInOutcome, destination: string | undefined) =>
            HttpServerResponse.text(signInPage(outcome, destination), {
              status: outcome === "connected" ? 200 : 400,
              contentType: "text/html; charset=utf-8",
              headers: SIGN_IN_PAGE_HEADERS,
            });

          if (state && url.searchParams.get("error") === "access_denied") {
            return respond("cancelled", yield* ideavo.cancel(state));
          }
          if (!state || !code) return respond("missing", undefined);
          const outcome = yield* ideavo.finish(state, code).pipe(Effect.result);
          return outcome._tag === "Success"
            ? respond("connected", outcome.success)
            : respond(outcome.failure.reason, undefined);
        }),
      );
  }),
);
