# @openblog/publishers

Publishing targets and taxonomy: Markdown files, WordPress (REST, application passwords) and Ghost (Admin API).

## Public API

- `MarkdownPublisher`, `WordPressPublisher`, `GhostPublisher`, `createPublishersFromConfig`
- `DefaultPublisherManager`: selects the publisher named by `OPENBLOG_DEFAULT_PUBLISHER`
- `taxonomy/`: static and WordPress-backed category and tag providers with a TTL cache

## Dependencies

- Workspace: `@openblog/logger`, `@openblog/types`
- External: `marked`, `sanitize-html`, `yaml`, `zod`

Behavior: [Publishing](../../docs/publishing.md). Adding one: [Extending](../../docs/extending.md#a-publisher).

Overview of every workspace: [Packages](../../docs/packages.md).
