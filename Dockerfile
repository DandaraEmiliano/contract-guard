# syntax=docker/dockerfile:1.7
# One Dockerfile, two deployable targets (Cloud Run services):
#   docker build --target api -t contract-guard-api .
#   docker build --target web -t contract-guard-web .

ARG NODE_IMAGE=node:22-alpine

# ---------- API ----------
FROM ${NODE_IMAGE} AS api-build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace apps/api --include-workspace-root
COPY apps/api apps/api
RUN npm run build --workspace apps/api

FROM ${NODE_IMAGE} AS api-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace apps/api --omit=dev && npm cache clean --force

FROM ${NODE_IMAGE} AS api
ENV NODE_ENV=production PORT=3001
WORKDIR /app
COPY --from=api-deps /app/node_modules ./node_modules
COPY --from=api-deps /app/package.json ./package.json
COPY apps/api/package.json apps/api/
COPY --from=api-build /app/apps/api/dist apps/api/dist
# SQL migrations and fixtures are resolved relative to dist (../../../../db).
COPY db db
USER node
EXPOSE 3001
CMD ["node", "apps/api/dist/main.js"]

# ---------- Web (Next.js standalone) ----------
FROM ${NODE_IMAGE} AS web-build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace apps/web --include-workspace-root
COPY apps/web apps/web
RUN npm run build --workspace apps/web

FROM ${NODE_IMAGE} AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 PORT=3000 HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=web-build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=web-build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
