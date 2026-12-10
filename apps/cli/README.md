# @openblog/cli

The `openblog` command line: the supported interface for runs, review, the topic backlog, the scheduler, settings and credentials, and the Docker image's default entry point.

## Public API

- `src/args.ts`: commands, flags and the help text (`parseCommand`)
- `src/run.ts`: `runCli` builds the application with `createApplication` and runs one command, returning the exit code
- `src/report.ts`: human and `--json` summaries, exit codes (`EXIT`)
- `src/config-command.ts`: `config` and `secrets`
- `src/dry-run.ts`: the throwaway database and stand-in publisher of `--dry-run`

## Dependencies

- Workspace: `@openblog/app`, `@openblog/config`, `@openblog/graph`, `@openblog/logger`, `@openblog/publishers`, `@openblog/shared`, `@openblog/types`
- External: `yaml`

Reference: [Operations](../../docs/operations.md#commands).

Overview of every workspace: [Packages](../../docs/packages.md).
