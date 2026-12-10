#!/bin/sh
# One image, two programs (ADR-046): `server` starts the HTTP API, anything else goes to the CLI.
set -e
if [ "$1" = "server" ]; then
  shift
  exec node apps/server/dist/main.js "$@"
fi
exec node apps/cli/dist/index.js "$@"
