# Sync server for Alraune. The build context is the repository root (needs packages/protocol and two files of src/shared):
#   docker build -f server/Dockerfile .
FROM node:24-alpine AS build
WORKDIR /repo/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY packages/protocol /repo/packages/protocol
# Layout and geometry of designs, shared by the app and the link view (web/design-view.js)
COPY src/shared/whiteboard.ts /repo/src/shared/whiteboard.ts
COPY src/shared/api/hub.ts /repo/src/shared/api/hub.ts
COPY server/ ./
RUN npm run build

FROM node:24-alpine
LABEL org.opencontainers.image.title="Alraune Sync Server" \
      org.opencontainers.image.licenses="AGPL-3.0-only" \
      org.opencontainers.image.source="https://github.com/m8rzel/alraune"
ENV NODE_ENV=production \
    PORT=8787 \
    HOST=0.0.0.0 \
    SQLITE_PATH=/data/alraune.db \
    BLOB_DIR=/data/blobs \
    NODE_OPTIONS=--disable-warning=ExperimentalWarning
WORKDIR /app
# The bundle contains all dependencies; only licenses and the source map come along
COPY --from=build /repo/server/dist/ ./dist/
# Web view for links (/l/:id): HTML, CSS and the bundled script
COPY --from=build /repo/server/web/link.html /repo/server/web/link.css /repo/server/web/frame.html ./web/
# Account pages (/konto): no build step, own scripts under a strict CSP (i18n.js: English/German texts)
COPY --from=build /repo/server/web/account.html /repo/server/web/account.css /repo/server/web/account.js /repo/server/web/i18n.js ./web/
COPY --from=build /repo/server/web/dist/ ./web/dist/
# Look of alraune.work: styles, fonts, images (account, payment, sign-in pages)
COPY --from=build /repo/server/web/brand/ ./web/brand/
COPY server/LICENSE server/README.md server/THIRD_PARTY_NOTICES.md ./
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:8787/healthz || exit 1
CMD ["node", "--enable-source-maps", "dist/server.js"]
