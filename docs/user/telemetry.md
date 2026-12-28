# Product usage data and diagnostics

Core is Ideavo's product, so [Ideavo's Privacy Policy](https://ideavo.ai/privacy-policy) and [Terms of Service](https://ideavo.ai/terms-of-service) apply.

Core sends no product usage data, error reports or connection diagnostics to T3 Code, and Settings has no telemetry level to change. Agent feedback reports are off too.

When you chat with Ideavo models, Core sends the recent prompts and replies of that chat to Ideavo to pick the ads shown under replies, with your Ideavo user ID, a hashed (SHA-256) form of your email, a session ID and basic device details (browser, operating system, language, time zone and screen size). Ideavo shares them with its advertising partners as described in its privacy policy. Turns that ran on other providers, such as Codex or Claude, are never sent. Ideavo's router also records the usage it bills to your workspace.

## Export diagnostics to your own OpenTelemetry receiver

This sends traces, metrics, and logs to a receiver that you run. It is the only diagnostics Core sends anywhere, and only to the endpoints you enter.

Open **Settings → Maintenance → Diagnostics** (per environment), enter OTLP HTTP endpoints (for example `http://localhost:4318/v1/traces`), save, and restart the server. Use **Test** to check the connection.

`T3CODE_OTLP_*_URL` and the standard `OTEL_EXPORTER_OTLP_*` variables override saved settings. For auth and protobuf, use `T3CODE_OTLP_HEADERS` / `T3CODE_OTLP_PROTOCOL=http/protobuf` or the standard `OTEL_EXPORTER_OTLP_*` equivalents.

Saved endpoints are sent without headers. For a receiver that needs auth headers, set its endpoint with `T3CODE_OTLP_*_URL` plus `T3CODE_OTLP_HEADERS`, or with `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` plus the matching `OTEL_EXPORTER_OTLP_[<SIGNAL>_]HEADERS`.
