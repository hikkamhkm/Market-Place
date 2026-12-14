FROM node:24-bookworm-slim AS build

WORKDIR /app
COPY . .
RUN npm ci
RUN npm run build:api && npm run build:admin && npm run build:shop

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
