# Сборка: один образ на всё — API и статика зрителя, табло и пульта (ADR-004: один экземпляр).
FROM node:22-alpine AS build
WORKDIR /app
RUN corepack enable
# Сначала манифесты: слой с зависимостями переживает правки кода.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/countries/package.json ./packages/countries/
COPY packages/engine/package.json ./packages/engine/
COPY packages/qr/package.json ./packages/qr/
COPY apps/server/package.json ./apps/server/
COPY apps/voter/package.json ./apps/voter/
COPY apps/scoreboard/package.json ./apps/scoreboard/
COPY apps/control/package.json ./apps/control/
RUN pnpm install --frozen-lockfile
COPY packages ./packages
COPY apps ./apps
# Публичный ключ Turnstile вшивается в сборку зрителя. Без него берётся тестовый, и боевой сервер отклонит все голоса.
ARG VITE_TURNSTILE_SITE_KEY
ENV VITE_TURNSTILE_SITE_KEY=$VITE_TURNSTILE_SITE_KEY
RUN pnpm -r build && pnpm prune --prod

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production STATIC_DIR=/app/static PORT=3000
# Сигналы доходят до Node, а не до оболочки: контейнер останавливается сразу.
RUN apk add --no-cache tini
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages ./packages
COPY --from=build /app/apps/server/package.json ./apps/server/
COPY --from=build /app/apps/server/node_modules ./apps/server/node_modules
COPY --from=build /app/apps/server/dist ./apps/server/dist
# Накатчик ищет миграции по пути ../../../db/migrations от своего каталога — раскладка та же, что в репозитории.
COPY db ./db
COPY --from=build /app/apps/voter/dist ./static/voter
COPY --from=build /app/apps/scoreboard/dist ./static/board
COPY --from=build /app/apps/control/dist ./static/admin
# Том с фотографиями наследует владельца каталога из образа: без этого процесс под node не сможет писать.
RUN mkdir -p /data/photos && chown node:node /data/photos
EXPOSE 3000
USER node
HEALTHCHECK --interval=30s --timeout=3s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
# Миграции накатываются перед стартом: один экземпляр, параллельных выкатов нет.
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["sh", "-c", "node apps/server/dist/migrate.js && node apps/server/dist/main.js"]
