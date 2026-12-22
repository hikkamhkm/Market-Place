# Running Hikkam locally

Run `docker compose up -d --build` from the repository root. The existing MySQL volume survives normal container replacement. The API migrates the database and seeds missing demo records on startup. Check `docker compose logs api` if startup fails.

Open [the portal](http://localhost:3000/) or go to [customer](http://localhost:8081/), [rider](http://localhost:8082/), [admin](http://localhost:4173/admin/) or [shop](http://localhost:4174/shop/). Each web app uses the API on its own origin. Staff cookies are shared across localhost ports, so use separate browser profiles for simultaneous shop and admin sessions.

## Operating rules

- Existing admins default to platform access. Under Admin controls, a platform admin can change another active admin's scope. Vendor handles shops, catalog handles warehouse stock and categories, delivery handles dispatch and areas, audit can read and download logs. Only platform admins can manage the general issue queue. Restrictions apply on each request.
- Audit filters apply to the JSON download. Narrow the filters if the file indicates truncation at 1,000 events. Three blocked scope checks in ten minutes open an issue.
- Vendors can check their last 30 days of orders in the packing queue. Vendor cancellations trigger a warning at 5% and a review issue at 10%. Delivery returns are shown separately. The system does not infer fault from a return.
- Notifications appear in My orders and the shop performance section on reload. Suspended and rejected owners see the decision reason after credential verification. Use only vendor-safe wording.
- Pickup moves a ready order out for delivery. A failed attempt requires a reason. A second failure opens an issue and blocks retries. An admin must inspect returned inventory before restocking.
- For partial cash deliveries, each ordered unit must be delivered or returned. The rider confirms the value of delivered items plus the original fee. The order retains the original quote. The settlement and cash report show the amount actually confirmed.
- After inspecting the return, an admin confirms the deduction or creates a new cash-on-delivery order for the returned units at the original prices with no second fee. There is no prepaid payment reversal. Stock, audit and settlement changes share one transaction.

## Boundaries

This development stack uses local demo credentials. Keep it on loopback. Proof links are HTTPS references. External file hosting, outbound email and payment services are outside this stack. Run integration tests against a separate MySQL schema whose name ends in `_test`.
