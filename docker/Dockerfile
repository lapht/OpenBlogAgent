# Production image of OpenBlogAgent (ADR-046, ADR-055): `docker run` starts the server, with the
# dashboard, the setup wizard and the scheduler; any other command goes to the CLI.
# Build context: the repository root.
# Debian (glibc) rather than Alpine: better-sqlite3 ships prebuilt binaries for it, so no compiler is needed.

# The embeddings model is the same for every architecture: download it once, natively.
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS models
WORKDIR /app
COPY scripts/fetch-models.mjs ./scripts/fetch-models.mjs
RUN node scripts/fetch-models.mjs /app/models/paraphrase-multilingual-MiniLM-L12-v2

FROM node:22-bookworm-slim AS build
WORKDIR /app
ENV HUSKY=0 \
    ONNXRUNTIME_NODE_INSTALL_CUDA=skip
COPY package.json package-lock.json tsconfig.base.json ./
COPY apps ./apps
COPY packages ./packages
RUN npm ci
RUN npm run build
# Drops dev dependencies but keeps the workspace links (node_modules/@openblog/* -> packages/*).
RUN npm prune --omit=dev
# onnxruntime-node (local embeddings, ADR-055): keep the CPU library of this platform only, no CUDA.
RUN cd node_modules/onnxruntime-node/bin/napi-v6 \
  && rm -rf darwin win32 \
  && find linux -name 'libonnxruntime_providers_cuda.so' -delete \
  && find linux -name 'libonnxruntime_providers_tensorrt.so' -delete \
  && arch="$(node -p process.arch)" \
  && find linux -mindepth 1 -maxdepth 1 ! -name "$arch" -exec rm -rf {} +

FROM node:22-bookworm-slim AS runner
# Set by the release workflow; the version the app reports comes from package.json, not from this.
ARG OPENBLOG_VERSION=dev
LABEL org.opencontainers.image.title="OpenBlogAgent" \
      org.opencontainers.image.description="Self-hosted AI blog writer: finds topics, writes, checks and publishes" \
      org.opencontainers.image.source="https://github.com/lapht/OpenBlogAgent" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${OPENBLOG_VERSION}"
WORKDIR /app
# One volume holds everything: database, keys, generated articles.
ENV NODE_ENV=production \
    OPENBLOG_DATA_DIR=/app/data \
    OPENBLOG_MEMORY_DB_PATH=/app/data/openblog-memory.db \
    OPENBLOG_OUTPUT_DIR=/app/data/articles \
    OPENBLOG_EMBEDDINGS_MODEL_DIR=/app/models/paraphrase-multilingual-MiniLM-L12-v2 \
    OPENBLOG_HOST=0.0.0.0 \
    ORT_DISABLE_TELEMETRY=1
# The workspace links point into apps/ and packages/, so both trees (with their dist folders) must ship.
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps ./apps
COPY --from=build /app/packages ./packages
COPY --from=models /app/models ./models
COPY scripts/check-embeddings.mjs ./scripts/check-embeddings.mjs
COPY LICENSE NOTICE ./
COPY --chmod=755 docker/entrypoint.sh /usr/local/bin/openblog-entrypoint
RUN mkdir -p /app/data/articles && chown -R node:node /app/data
USER node
VOLUME ["/app/data"]
EXPOSE 3000
# Only meaningful for the server (the default command); a CLI run exits before the first check.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.OPENBLOG_PORT || 3000) + '/health').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["openblog-entrypoint"]
CMD ["server"]
