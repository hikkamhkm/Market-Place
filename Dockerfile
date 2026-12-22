FROM node:24-bookworm-slim AS build

WORKDIR /app
COPY package*.json ./
COPY apps/admin-dashboard/package.json ./apps/admin-dashboard/
COPY apps/shop-dashboard/package.json ./apps/shop-dashboard/
COPY apps/customer-mobile/package.json ./apps/customer-mobile/
COPY apps/rider-mobile/package.json ./apps/rider-mobile/
COPY backend/api/package.json ./backend/api/
COPY packages/shared/package.json ./packages/shared/
COPY packages/mobile-ui/package.json ./packages/mobile-ui/
COPY packages/dashboard/package.json ./packages/dashboard/
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build:api && npm run build:admin && npm run build:shop
RUN npx --no-install --workspace @grocery/customer-mobile expo export --platform web --max-workers 2 && \
    npx --no-install --workspace @grocery/rider-mobile expo export --platform web --max-workers 2

FROM node:24-bookworm-slim AS runtime

ENV NODE_ENV=development
ENV HOST=0.0.0.0
ENV PORT=3000
WORKDIR /app

COPY --from=build /app/package*.json ./
COPY --from=build /app/apps ./apps
COPY --from=build /app/backend ./backend
COPY --from=build /app/packages ./packages
COPY --from=build /app/node_modules ./node_modules

EXPOSE 3000
CMD ["node", "--env-file-if-exists=.env", "backend/api/dist/index.js"]
