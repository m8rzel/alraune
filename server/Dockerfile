# Sync-Server für Alraune. Build-Kontext ist das Repo-Wurzelverzeichnis (braucht packages/protocol):
#   docker build -f server/Dockerfile .
FROM node:24-alpine AS build
WORKDIR /repo/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY packages/protocol /repo/packages/protocol
COPY server/ ./
RUN npm run build

FROM node:24-alpine
LABEL org.opencontainers.image.title="Alraune Sync-Server" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.source="https://github.com/m8rzel/alraune"
ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    SQLITE_PATH=/data/alraune.db \
    BLOB_DIR=/data/blobs \
    NODE_OPTIONS=--disable-warning=ExperimentalWarning
WORKDIR /app
# Bündel enthält alle Abhängigkeiten; nur Lizenzen und Quellkarte kommen mit
COPY --from=build /repo/server/dist/ ./dist/
# Web-Ansicht für Links (/l/:id): HTML, CSS und das gebündelte Skript
COPY --from=build /repo/server/web/link.html /repo/server/web/link.css /repo/server/web/frame.html ./web/
# Konto-Seiten (/konto): ohne Build, eigene Skripte unter strenger CSP
COPY --from=build /repo/server/web/account.html /repo/server/web/account.css /repo/server/web/account.js ./web/
COPY --from=build /repo/server/web/dist/ ./web/dist/
# Look von alraune.work: Stile, Schriften, Bilder (Konto, Bezahlen, Anmelden)
COPY --from=build /repo/server/web/brand/ ./web/brand/
COPY server/LICENSE server/README.md server/THIRD_PARTY_NOTICES.md ./
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8787/healthz || exit 1
CMD ["node", "--enable-source-maps", "dist/server.js"]
