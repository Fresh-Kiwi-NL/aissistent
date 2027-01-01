FROM node:24-slim AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY web/ ./
COPY languages/ /languages/
RUN npm run build

FROM node:24-slim
WORKDIR /app/server
COPY server/package.json server/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && install -d -o node -g node /data /data/db /data/workspace && install -d -o root -g root -m 1733 /data/spaces
COPY server/src ./src
COPY languages/ /app/languages/
COPY --from=web /web/dist /app/web/dist
ENV NODE_ENV=production DB_PATH=/data/db/assistant.db WORKSPACE_DIR=/data/workspace SPACES_DIR=/data/spaces WEB_DIR=/app/web/dist
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD ["node", "-e", "fetch(`http://localhost:${process.env.PORT||8080}/api/v1/health`).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# Node runs the TypeScript directly, so there is no separate server build.
CMD ["node", "src/index.ts"]
