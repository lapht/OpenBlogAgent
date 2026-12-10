# Examples

Files you can copy and adapt. Each one is parsed by `tests/unit/examples.test.ts`, so they stay valid.

| File                                                         | Use                                                                                                  |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| [`brief.yaml`](brief.yaml)                                   | `openblog generate --brief examples/brief.yaml`: audience, tone, keywords, word range, sources       |
| [`research-sources.yaml`](research-sources.yaml)             | `OPENBLOG_RESEARCH_SOURCES_FILE`: feeds and sitemaps for the topic backlog                           |
| [`settings.yaml`](settings.yaml)                             | `openblog config import examples/settings.yaml`: runtime settings stored as one version              |
| [`docker-compose.override.yml`](docker-compose.override.yml) | Second Compose file: pin the image, accept LAN host names, mount the sources file, run the scheduler |

See [Getting started](../docs/getting-started.md) and [Configuration](../docs/configuration.md).
