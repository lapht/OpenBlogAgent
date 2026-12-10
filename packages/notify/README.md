# @openblog/notify

Webhook notifications when a run needs a person (generic JSON, Slack, Discord), with bounded retries; failures are logged, never thrown into a run.

## Public API

- `createWebhookNotifier(options)` and `Notifier` (`notify`, `test`)

## Dependencies

- Workspace: `@openblog/logger`, `@openblog/types`
- External: none

Configuration: [Notifications](../../docs/configuration.md#notifications).

Overview of every workspace: [Packages](../../docs/packages.md).
