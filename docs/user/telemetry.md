# Product usage data and diagnostics

Core sends no product usage data, error reports or connection diagnostics, and Settings has no telemetry level to change. `T3CODE_TELEMETRY_ENABLED`, `DO_NOT_TRACK` and a managed `telemetry` policy have nothing left to turn off.

Agent feedback reports are off too: agents cannot file them and Settings has no feedback row.

Ideavo models run through Ideavo's router, which records the usage it bills to your workspace.

## Export diagnostics to your own OpenTelemetry receiver

This sends traces, metrics, and logs to a receiver that you run. It is the only diagnostics Core sends anywhere, and only to the endpoints you enter.

Open **Settings → Maintenance → Diagnostics** (per environment), enter OTLP HTTP endpoints (for example `http://localhost:4318/v1/traces`), save, and restart the server. Use **Test** to check the connection.

`T3CODE_OTLP_*_URL` and the standard `OTEL_EXPORTER_OTLP_*` variables override saved settings. For auth and protobuf, use `T3CODE_OTLP_HEADERS` / `T3CODE_OTLP_PROTOCOL=http/protobuf` or the standard `OTEL_EXPORTER_OTLP_*` equivalents.

Saved endpoints are sent without headers. For a receiver that needs auth headers, set its endpoint with `T3CODE_OTLP_*_URL` plus `T3CODE_OTLP_HEADERS`, or with `OTEL_EXPORTER_OTLP_ENDPOINT` / `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` plus the matching `OTEL_EXPORTER_OTLP_[<SIGNAL>_]HEADERS`.
