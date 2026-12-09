# syntax=docker/dockerfile:1

# ---- build: install, compile both packages, and extract prod-only trees ----
FROM node:22-bookworm-slim AS build
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
WORKDIR /repo

# Corepack picks the pnpm version from "packageManager" in package.json.
COPY package.json ./
RUN corepack enable && corepack prepare --activate

COPY pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/api/package.json packages/api/
COPY packages/mcp/package.json packages/mcp/
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store

COPY packages ./packages
RUN pnpm build

# --legacy: pnpm 10 only deploys from workspaces with inject-workspace-packages otherwise.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm --filter @cp-mcp/api deploy --legacy --prod --store-dir /pnpm/store /out/api \
 && pnpm --filter @cp-mcp/mcp deploy --legacy --prod --store-dir /pnpm/store /out/mcp

# ---- api: REST API in front of CP's gateway ----
FROM gcr.io/distroless/nodejs22-debian12:nonroot AS api
LABEL org.opencontainers.image.title="cp-mcp-api" \
      org.opencontainers.image.description="REST API for CP - Comboios de Portugal (unofficial), used by the cp-mcp MCP server" \
      org.opencontainers.image.source="https://github.com/randrade23/cp-mcp" \
      org.opencontainers.image.licenses="MIT"
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787
WORKDIR /app
COPY --from=build /out/api/package.json ./package.json
COPY --from=build /out/api/node_modules ./node_modules
COPY --from=build /out/api/dist ./dist
EXPOSE 8787
CMD ["dist/server.js"]

# ---- server: read-only MCP server over Streamable HTTP ----
FROM gcr.io/distroless/nodejs22-debian12:nonroot AS server
LABEL org.opencontainers.image.title="cp-mcp-server" \
      org.opencontainers.image.description="Read-only MCP server (Streamable HTTP) for CP - Comboios de Portugal (unofficial)" \
      org.opencontainers.image.source="https://github.com/randrade23/cp-mcp" \
      org.opencontainers.image.licenses="MIT"
ENV NODE_ENV=production MCP_TRANSPORT=http MCP_HTTP_HOST=0.0.0.0 MCP_HTTP_PORT=8797 MCP_READONLY=1
WORKDIR /app
COPY --from=build /out/mcp/package.json ./package.json
COPY --from=build /out/mcp/node_modules ./node_modules
COPY --from=build /out/mcp/dist ./dist
EXPOSE 8797
CMD ["dist/index.js"]
