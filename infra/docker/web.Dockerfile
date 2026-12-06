# Stage 1: Build React 19 + Vite frontend
FROM node:20-alpine AS builder

WORKDIR /workspace
RUN corepack enable && corepack prepare pnpm@9.6.0 --activate

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml* ./
COPY apps/web/package.json ./apps/web/
COPY packages/shared-contracts/package.json ./packages/shared-contracts/

RUN pnpm install --frozen-lockfile || pnpm install

COPY apps/web ./apps/web
COPY packages/shared-contracts ./packages/shared-contracts

# Empty VITE_API_BASE_URL uses same-origin Nginx reverse proxy (/api -> api:8000)
ENV VITE_API_BASE_URL=""
RUN pnpm --filter @episcope/web build

# Stage 2: Production Nginx serving static bundle + SSE/Range reverse proxy
FROM nginx:1.27-alpine

COPY infra/nginx/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /workspace/apps/web/dist /usr/share/nginx/html

EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
