# Shopping and delivery guide

## Try the workflow locally

Run `docker compose up -d --build` from the repository root with Docker Desktop running. Compose runs the database migrations and demo seed on startup. Existing demo rows are preserved. Product and branding files use the `marketplace_media` volume. Keep this volume together with the MySQL database when backing up or restoring. Offer banners are stored in MySQL. Outside Compose, configure a persistent writable `MEDIA_DIR` before starting the API.

| Page | What to try |
| --- | --- |
| [Vendor](http://localhost:3000/shop/) | Open **Product listings**, submit a new item with its photo, then check the review status. Use **Inventory** to adjust stock or prices. |
| [Admin](http://localhost:3000/admin/) | Use **Approval center** to find pending requests. Review the photo, shop identity and promotion separately. Explain a rejection or request for changes. |
| [Customer](http://localhost:8081/) | Start in the warehouse. Open **Partner shops**, search, choose a shop and add a product. Switch baskets to check each store’s prices and delivery fee. |
| [Rider](http://localhost:8082/) | Pick up an assigned ready order, share GPS and send a delay request while parked. Check **Delivery support** in the admin dashboard for the request. |

## Publication and pricing

- A new product requires one or two still JPEG, PNG or WebP photos. Each original must be at least 600 × 600 pixels and at most 2 MiB. The server decodes and compresses each accepted photo to WebP at 300,000 bytes or less. An admin checks that the picture genuinely depicts the item. Existing listings remain available. A pending edit keeps the previously approved product visible.
- In **Shop branding**, owners submit a theme, layout, shop details, searchable names, opening hours and coverage. Customers see the approved version. Enter Tamil, Sinhala and English aliases to improve matching. Search includes a limited grocery vocabulary. **Nearby** needs device permission and shop coordinates.
- In **Offers**, the vendor proposes a discount and a time range. Approval checks the reference price against available price history over 30 days. Revising an offer requires another review. Expiry, availability, limits and prices are checked on the server at checkout. Buy-one-get-one deals require pairs.
- Customers can save favourite shops and addresses, opt into deal alerts, and review purchases after delivery. Vendors can see feedback, complaints, sales and stock information under **Reviews & insights**.

## Delivery decisions

1. The vendor marks an order ready. A customer can enable handover codes before pickup. When enabled, the rider needs the pickup code from the shop or warehouse and the delivery code from the customer.
2. Pickup starts a 15-minute target and notifies the packing team. The rider can share GPS for the active order. Keep the rider app open and grant location permission. On the web use localhost or HTTPS.
3. The customer opens the order to follow its progress. With a destination pin and fresh GPS, the arrival estimate uses straight-line distance at 15 km/h and approved extra time. Otherwise the target time is shown. Traffic and road routing are excluded. Map tiles require internet access.
4. The rider parks safely, selects **Report delay**, chooses a reason and requests extra time. Dispatch can chat, approve an extension or decline. Only approval changes the target. An unanswered request triggers an admin alert after two minutes. GPS older than one minute is treated as unavailable.
5. Completing or failing a delivery clears shared GPS. A retry starts a new target. Notifications and dispatch updates are in-app and refresh periodically.

## Checks

Run `npm run build` and `npm run lint`. For integration tests, use an isolated migrated MySQL test database via `TEST_DATABASE_URL`, set `NODE_ENV=test` and point `PLAYWRIGHT_CHROMIUM_EXECUTABLE` at a local Chromium browser. Run `node --test --test-concurrency=1 backend/api/test/*.test.mjs test-ui/*.test.mjs`. Use two real phones for a final GPS and permissions field test before deployment.

See the [ER model](VENDOR_ER_MODEL.md) and [data dictionary](VENDOR_DATA_DICTIONARY.md) for the underlying records.
