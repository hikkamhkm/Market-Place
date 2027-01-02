# Grocery Marketplace

An Eastern Sri Lanka grocery marketplace. Customers can buy from the company warehouse in **Marketplace** or choose a partner in **Shops**. Each order uses one fulfillment location, one inventory reservation, and one rider pickup. The MVP uses cash on delivery.

## Apps

- `apps/customer-mobile` — Expo app for location selection, grocery browsing, basket, checkout, and tracking.
- `apps/rider-mobile` — Expo app for assigned deliveries, pickup, cash collection, and failed delivery attempts.
- `apps/admin-dashboard` — React dashboard for warehouse stock, packing, shop onboarding, rider dispatch, and delivery areas.
- `apps/shop-dashboard` — React dashboard for the signed-in shop's inventory and packing queue.
- `backend/api` — Express API. It serves the built dashboards at `/admin/` and `/shop/`.
- `backend/database` — MySQL migrations and optional demo data.
- `packages/shared` — API contracts, request client, and order statuses shared across apps.

## Local setup

Use Node.js 24 LTS, npm, and MySQL 8.4 with InnoDB.

1. Create an empty MySQL database and account. Use a separate, disposable test schema with a name ending in `_test`.
2. Copy `.env.example` to `.env` and set `DATABASE_URL` and `TEST_DATABASE_URL` for the two schemas. URL-encode special characters in credentials.
3. Run these commands from the project root.

```text
npm ci
npm run build:api
npm run db:migrate
npm run build:admin
npm run build:shop
npm run start:api
```

Open `http://127.0.0.1:3000/admin/` or `http://127.0.0.1:3000/shop/`. The browser dashboards use the same host as the API for their session cookies. The API exposes `/health/live` and `/health/ready`.

### Demo users and stock

Set `DEMO_PASSWORD` in your development shell to a password of at least 12 characters and run `npm run db:seed` after migrating. This adds sample stock, two partner shops and delivery areas, and these accounts:

- Customer — `customer@grocery.example`
- Rider — `rider@grocery.example`
- Admin — `admin@grocery.example`
- Shop managers — `lagoon@grocery.example` and `kallady@grocery.example`

Rerunning the seed preserves existing prices, stock and account passwords. The seed command is disabled when `NODE_ENV=production`. Customers can register in their app. For staff accounts, set `PROVISION_PASSWORD` in the operator's shell and run `npm run user:create -- <admin|shop|rider> <email> "<name>"`.

For assisted account recovery, follow the [operator procedure](docs/ARCHITECTURE.md#assisted-account-recovery).

Shop owners can apply through **Create account** on the shop login page. Provide private document references for identity, business registration, address and payout details. Admins review the application under **Partner shops → Shop applications** and verify each document before approval. Approval activates the account and creates the linked shop. After rejection, an admin can reopen the application so the owner can submit a revised version.

See the [requirements draft](docs/REQUIREMENTS_VENDOR_ADMIN_DELIVERY.md) for proposed policies and the [API reference](docs/openapi.json) for current request fields, permissions and responses.

### Mobile apps

Start Metro separately for each app. Stop the first process or pass a different Metro port when starting the second.

```text
npm run dev --workspace @grocery/customer-mobile
npm run dev --workspace @grocery/rider-mobile
```

For a physical device or a hosted API, set `EXPO_PUBLIC_API_URL` to the API origin. Android emulator builds default to `http://10.0.2.2:3000`. The iOS simulator defaults to `http://127.0.0.1:3000`. Use a compatible Expo development build or Expo Go version for the selected SDK. Use HTTPS and the deployed API origin for release builds.

## Verification

- `npm run verify` runs lint, all builds, API tests, and browser workflows.
- `npm run lint` checks the workspace.
- `npm run test:api` builds the API and runs the HTTP and MySQL integration suites.
- `npm run build:admin` and `npm run build:shop` type-check and build the dashboards.
- `npm run build:customer` and `npm run build:rider` type-check and export the Android, iOS and web bundles.
- `npm run test:ui` runs the dashboard and mobile web flows after building the apps. Set `PLAYWRIGHT_CHROMIUM_EXECUTABLE` to a Chromium browser executable or install the test browser with `npx playwright-core install chromium`.
- `npm audit` checks the resolved dependency lockfile.

Use `TEST_DATABASE_URL` for both integration suites. The tests run migrations and insert isolated fixtures, then remove them. Never point these tests at an application database. Mobile browser tests run the Expo web exports against the same real API as the dashboard tests. Device testing is a separate pilot acceptance check.

See the [architecture and release notes](docs/ARCHITECTURE.md), [OpenAPI contract](docs/openapi.json), and [engineering practice assessment](docs/ENGINEERING_PRACTICES.md).
"# marketplace" 
