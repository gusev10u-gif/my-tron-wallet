FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY miniapp/package.json miniapp/
RUN npm ci
COPY server server
COPY miniapp miniapp
RUN npm run build -w miniapp && npm run build -w server && npm prune --omit=dev

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production NODE_NO_WARNINGS=1
COPY --from=build /app/node_modules node_modules
COPY --from=build /app/server/package.json server/
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/miniapp/dist miniapp/dist
WORKDIR /app/server
RUN mkdir -p /data && chown node:node /data
USER node
ENV DB_PATH=/data/wallet.db TG_SESSION_PATH=/data/tg.session
EXPOSE 3000
CMD ["node", "dist/index.js"]
