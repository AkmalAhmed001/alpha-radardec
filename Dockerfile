# Build the dashboard and scanner in a dependency-complete stage.
FROM node:20-bookworm-slim AS build
WORKDIR /app
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl python3 make g++ \
  && rm -rf /var/lib/apt/lists/* \
  && curl -fsSLo /app/rds-global-bundle.pem https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem
COPY package*.json ./
RUN npm install --no-audit --no-fund
COPY . .
RUN npm run lint
RUN npm run build

# Runtime image includes production dependencies and verified RDS CA roots only.
FROM node:20-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV SCANNER_ONLY=true
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY package*.json ./
RUN npm install --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build /app/dist ./dist
# Keep backend executable and source maps outside Express's publicly served dist directory.
COPY --from=build /app/dist/server.cjs ./server.cjs
RUN rm -f ./dist/server.cjs ./dist/server.cjs.map
COPY --from=build /app/rds-global-bundle.pem ./rds-global-bundle.pem
EXPOSE 3000
CMD ["node", "server.cjs"]
