# Production image of OpenBlogAgent: the CLI by default, the HTTP server with `server` (ADR-022, ADR-046).
# Build context: the repository root.
# Debian (glibc) rather than Alpine: better-sqlite3 ships prebuilt binaries for it, so no compiler is needed.

FROM node:20-bookworm-slim AS build
WORKDIR /app
ENV HUSKY=0
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps ./apps
COPY packages ./packages
RUN npm ci
RUN npm run build
# Drops dev dependencies but keeps the workspace links (node_modules/@openblog/* -> packages/*).
RUN npm prune --omit=dev

FROM node:20-bookworm-slim AS runner
# Set by the release workflow; the version the app reports comes from package.json, not from this.
ARG OPENBLOG_VERSION=dev
LABEL org.opencontainers.image.title="OpenBlogAgent" \
      org.opencontainers.image.description="Autonomous blog article agent: CLI and HTTP server" \
      org.opencontainers.image.source="https://github.com/lapht/OpenBlogAgent" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${OPENBLOG_VERSION}"
WORKDIR /app
ENV NODE_ENV=production \
    OPENBLOG_MEMORY_DB_PATH=/app/data/openblog-memory.db \
    OPENBLOG_OUTPUT_DIR=/app/output/articles \
    OPENBLOG_HOST=0.0.0.0
# The workspace links point into apps/ and packages/, so both trees (with their dist folders) must ship.
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps ./apps
COPY --from=build /app/packages ./packages
COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/openblog-entrypoint
RUN mkdir -p /app/data /app/output/articles && chown -R node:node /app/data /app/output
USER node
VOLUME ["/app/data", "/app/output"]
EXPOSE 3000
# No HEALTHCHECK in the image: the CLI runs once and exits. The Compose `server` service has one.
ENTRYPOINT ["openblog-entrypoint"]
CMD ["--help"]
