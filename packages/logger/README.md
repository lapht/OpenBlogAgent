# @openblog/logger

Pino logger with secret redaction and per-run log context (ADR-024). Logs go to stderr as JSON lines.

## Public API

- `logger`, `createLogger`, `ILogger`
- `withLogContext`, `withScope`: add `workflowId`, `step` and `attempt` to every line
- `REDACT_PATHS`: the keys that are never logged

## Dependencies

- Workspace: `@openblog/types`
- External: `pino`, `pino-pretty`

`OPENBLOG_LOG_LEVEL` and `OPENBLOG_LOG_PRETTY` control it.

Overview of every workspace: [Packages](../../docs/packages.md).
