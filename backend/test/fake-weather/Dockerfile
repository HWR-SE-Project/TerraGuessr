# syntax=docker/dockerfile:1
# Deterministic fake weather server (MET Norway Locationforecast 2.0) for e2e tests. Zero dependencies.
FROM node:22-alpine
WORKDIR /app
COPY server.mjs ./
EXPOSE 4000
CMD ["node", "server.mjs"]
