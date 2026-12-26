# Meridian — Production Single-Container Build (Node.js 22 + Express API + React 19 UI)
# Serves both built static React UI (web/dist) and all 17 core Express API routes on $PORT.
FROM node:22-slim

WORKDIR /app

# Install production root dependencies first for optimal layer caching
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Install and build React 19 web frontend (includes web/public logos & favicons)
COPY web/package.json web/package-lock.json ./web/
RUN npm --prefix web ci

COPY server ./server
COPY web ./web
RUN npm --prefix web run build && rm -rf web/node_modules

ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV MERIDIAN_TRUST_PROXY=1

EXPOSE 4020

CMD ["node", "server/index.mjs"]
