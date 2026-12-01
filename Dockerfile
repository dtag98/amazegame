FROM node:22-alpine AS build
WORKDIR /app
COPY client/package*.json ./client/
RUN cd client && npm install
COPY client ./client
COPY shared ./shared
RUN cd client && npm run build

FROM node:22-alpine
WORKDIR /app/server/game
COPY server/game/package*.json ./
RUN npm ci --omit=dev
COPY server/game ./
COPY shared /app/shared
COPY --from=build /app/client/dist ./public
COPY scripts/ensure-jwt-keys.mjs ./ensure-jwt-keys.mjs
EXPOSE 3002
CMD ["node", "index.js"]
