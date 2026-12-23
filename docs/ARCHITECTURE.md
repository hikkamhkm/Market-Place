# MVP architecture

The four clients share one Express API and one MySQL 8.4 database. The API has modules for identity, catalog and inventory, checkout, and fulfillment. React and Expo clients call the same versioned API. Pricing, access control, and status transitions are enforced in the API.

## Orders and stock

Customers choose the warehouse or a specific partner shop. Each cart belongs to one location. A product can have a different price and stock count in each location. An order retains its fulfillment location and snapshots its purchase price, delivery area and fee, address, and contact phone.

- Checkout revalidates the quote and locks the selected location's inventory rows in product order. The reservation, order, lines and first event commit in one transaction. A duplicate key and request replay the existing order.
- Packing moves an order from placed to packing to ready. Only the warehouse admin or owning shop can pack it. Admin staff can assign a rider before pickup.
- Only the assigned rider can record pickup. It decreases on-hand and reserved quantities together. Delivery requires confirmation of cash collection. Successful order actions have idempotency keys and recorded events.
- A permitted cancellation before pickup releases reserved stock. A failed delivery can be reopened by an admin or resolved as returned. Staff confirm physical receipt and whether any items can be returned to available stock.
- Customer order reads are scoped to the customer. Shop reads and writes are scoped to membership. Riders see only their assignments. Shops receive packing details without customer phone numbers or delivery addresses. Riders stop receiving delivery contact details after an order closes.

The MVP uses manual dispatch and status updates. Cash collection is recorded per order. Pilot operators need an agreed cash reconciliation and partner settlement process.

## Operation and pilot release

Run migrations with a schema-management account using `MIGRATION_DATABASE_URL`. Give the API runtime account only the privileges it needs. Set `APP_ORIGIN` to the external HTTPS origin in production and route the dashboards and API through that same origin. Configure `TRUST_PROXY_HOPS` only when requests must traverse that fixed number of trusted proxies. Use runtime-injected credentials and a separate MySQL schema for tests. Set `tls=true` on the database URL when using MySQL's TLS with a trusted server certificate. Treat application logs and order data as separate access scopes.

Before a pilot, validate the chosen locations and fees, staff and customer account recovery, data retention and deletion workflows, platform builds on physical devices, backup restore, migration recovery, and monitoring ownership. Measure normal checkout and database lock behavior using representative data and agree on performance and recovery targets with operations. Keep demo records in the development database and use a separate database for the pilot.

Each migration creates MySQL tables individually. Keep a pre-release backup and test restoration. MySQL DDL can commit independently, so recover a failed migration by inspecting the recorded version and schema before continuing. Use compatible schema changes and a rehearsed rollback or forward fix when an API or mobile client version is already in use.

### Assisted account recovery

An authorized operator can reset the password of an active customer or staff account. Verify the requester through an approved channel before using the command. If identity cannot be verified, refer the request to the support owner. Record the operator, account identifier, timestamp and outcome in the restricted support record.

With the API built and the intended database selected, set `RESET_PASSWORD` in the operator's process environment using a secure input method and run `npm run user:reset-password -- <account-email>`. Use a unique, strong password and agree with the account owner on secure handling. Clear the environment variable after use. The command revokes existing sessions in the same transaction as the password update. Confirm that the account owner can sign in.
