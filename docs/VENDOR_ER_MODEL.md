# Hikkam marketplace ER model

[Field definitions, types and keys](VENDOR_DATA_DICTIONARY.md) · [Migrations](../backend/database/migrations)

## How a sale becomes a payout

A shop is a row in `locations` with kind `shop`. One owner can operate several shops. Each shop has its own staff permissions, commission rates and payment destinations.

```mermaid
erDiagram
    users ||--o| shop_applications : submits
    users ||--o{ location_memberships : joins
    locations ||--o{ location_memberships : grants
    locations ||--o| vendor_profiles : describes
    locations ||--o{ orders : fulfills
    orders ||--o{ delivery_attempts : records
    orders ||--o| delivery_settlements : collects
    orders ||--o| vendor_earnings : earns
    commission_rules |o--o{ vendor_earnings : prices
    vendor_earnings ||--o{ payout_items : contributes
    vendor_payouts ||--|{ payout_items : contains
    payout_accounts ||--o{ vendor_payouts : receives
    vendor_payouts ||--|{ payout_events : records
```

## Physical relationships

Each diagram groups foreign keys by the table that stores them. A line label names the child columns. A circle means optional, a bar means one and a fork means many. The overview shows business expectations for payout items and events. The physical diagrams show what MySQL can enforce. Shared entities repeat across diagrams.

### Shops and staff

```mermaid
erDiagram
    users |o--o{ users : "vendor_status_changed_by"
    locations ||--o| vendor_profiles : "location_id"
    locations ||--o{ location_memberships : "location_id"
    users ||--o{ location_memberships : "user_id"
    locations ||--o{ staff_invitations : "location_id"
    users ||--o{ staff_invitations : "invited_by"
    locations ||--o{ staff_events : "location_id"
    users ||--o{ staff_events : "actor_id"
    users |o--o{ staff_events : "member_id"
    staff_invitations |o--o{ staff_events : "invitation_id"
```

### Applications and verification

```mermaid
erDiagram
    users ||--o| shop_applications : "user_id"
    users |o--o{ shop_applications : "reviewed_by"
    shop_applications ||--o{ application_versions : "user_id"
    application_versions ||--o{ verification_documents : "user_id, version"
    users |o--o{ verification_documents : "checked_by"
    application_versions ||--o{ approval_decisions : "user_id, version"
    users ||--o{ approval_decisions : "reviewer_id"
```

### Catalog and stock

```mermaid
erDiagram
    categories |o--o{ categories : "parent_id"
    categories |o--o{ products : "category_id"
    locations ||--o{ location_products : "location_id"
    products ||--o{ location_products : "product_id"
    location_products ||--o{ product_variants : "location_id, product_id"
    location_products ||--o{ product_media : "location_id, product_id"
    product_variants |o--o{ product_media : "variant_id, location_id, product_id"
    location_products ||--o{ inventory_events : "location_id, product_id"
    users ||--o{ inventory_events : "actor_id"
```

### Orders and dispatch

```mermaid
erDiagram
    users ||--o{ orders : "customer_id"
    locations ||--o{ orders : "location_id"
    delivery_areas ||--o{ orders : "delivery_area_id"
    orders ||--o{ order_items : "order_id, location_id"
    location_products ||--o{ order_items : "location_id, product_id"
    orders ||--o{ order_events : "order_id"
    users ||--o{ order_events : "actor_id"
    users |o--o{ order_events : "related_user_id"
    orders ||--o| delivery_assignments : "order_id"
    users ||--o{ delivery_assignments : "rider_id"
    users ||--o{ delivery_assignments : "assigned_by"
```

### Delivery evidence and cash

```mermaid
erDiagram
    orders ||--o{ delivery_attempts : "order_id"
    users ||--o{ delivery_attempts : "rider_id"
    delivery_attempts ||--o{ delivery_attempt_items : "attempt_id"
    delivery_attempts ||--o{ delivery_issue_attachments : "attempt_id"
    orders ||--o| delivery_settlements : "order_id"
```

### Commission and earnings

```mermaid
erDiagram
    locations ||--o{ commission_rules : "location_id"
    users ||--o{ commission_rules : "created_by"
    orders ||--o| vendor_earnings : "order_id, location_id"
    commission_rules |o--o{ vendor_earnings : "location_id, rule_id"
    vendor_payouts |o--o{ vendor_earnings : "location_id, payout_id"
    vendor_earnings ||--o{ commission_adjustments : "order_id"
    users ||--o{ commission_adjustments : "actor_id"
```

### Payouts and payment history

```mermaid
erDiagram
    locations ||--o{ payout_accounts : "location_id"
    users ||--o{ payout_accounts : "created_by"
    users |o--o{ payout_accounts : "verified_by"
    payout_accounts ||--o{ vendor_payouts : "location_id, account_id"
    vendor_payouts ||--o{ payout_items : "payout_id"
    vendor_earnings ||--o{ payout_items : "order_id"
    vendor_payouts ||--o{ payout_events : "payout_id"
    users ||--o{ payout_events : "actor_id"
```

### Access and audit

```mermaid
erDiagram
    users ||--o| admin_permissions : "user_id"
    users ||--o{ admin_audit_events : "actor_id"
    users ||--o{ admin_issues : "reporter_id"
    users |o--o{ admin_issues : "assigned_to"
    users ||--o{ sessions : "user_id"
    users ||--o{ notifications : "user_id"
```

### Product and storefront approval

```mermaid
erDiagram
    categories |o--o{ product_reviews : "category_id"
    location_products ||--o{ product_reviews : "location_id, product_id"
    users |o--o{ product_reviews : "reviewed_by"
    users ||--o{ product_reviews : "submitted_by"
    locations ||--o{ storefront_versions : "location_id"
    users ||--o{ storefront_versions : "submitted_by"
    users |o--o{ storefront_versions : "reviewed_by"
```

### Campaigns and price history

```mermaid
erDiagram
    location_products ||--o{ offers : "location_id, product_id"
    users ||--o{ offers : "submitted_by"
    offers |o--o| offers : "previous_id"
    offers ||--o| offer_banners : "offer_id"
    offers ||--o{ offer_redemptions : "offer_id"
    orders ||--o{ offer_redemptions : "order_id"
    location_products ||--o| offer_price_baselines : "location_id, product_id"
```

### Delivery tracking

```mermaid
erDiagram
    orders ||--o| order_destinations : "order_id"
    orders ||--o| delivery_tracking : "order_id"
    orders ||--o{ dispatch_messages : "order_id"
    users ||--o{ dispatch_messages : "actor_id"
    users ||--o{ dispatch_messages : "rider_id"
    users |o--o{ dispatch_messages : "decided_by"
```

### Customer preferences and community

```mermaid
erDiagram
    users ||--o| customer_preferences : "customer_id"
    users ||--o{ favourite_shops : "customer_id"
    locations ||--o{ favourite_shops : "location_id"
    delivery_areas ||--o{ saved_addresses : "area_id"
    users ||--o{ saved_addresses : "customer_id"
    orders ||--o| shop_reviews : "order_id"
    orders ||--o{ order_complaints : "order_id"
    locations ||--o| stock_alert_settings : "location_id"
    users ||--o{ product_views : "customer_id"
    location_products ||--o{ product_views : "location_id, product_id"
```

## Technical review

The physical model was checked against MySQL 8.4 after migrations 001 through 017. All 53 application tables, 393 columns and 93 foreign key constraints have matching entries in the linked dictionary. This review covers schema structure and tested behavior. Business sign-off is pending.

| Review area | Finding and decision |
|---|---|
| Ownership | The membership key pairs a user and shop. Existing members retain owner access. Confirm these assignments before a production migration. Each shop profile is keyed by location. |
| Staff | Only owners may invite, revoke, change or remove non-owners. The invited person accepts with an email-bound single-use code. Pack and inventory access are independent. Managers with packing permission may cancel. Employees may not. |
| Verification | Every version has identity, registration, address and payout evidence references for new applications. Reviewers check the underlying evidence externally. Expired or unverified documents block approval. Rejection and reopening preserve the original decision. |
| Legacy data | The migration snapshots existing applications as version 1. An older pending application without evidence requires rejection, reopening and resubmission. Past earnings start with an unassessed fee. |
| Delivery | One order can have multiple attempts. Only a successful shop delivery creates an earning. The settlement stores cash and returned goods. Unresolved partial returns cannot enter a payout. |
| Fees | Latest shop rule at delivery. A percent rate of 100 means 1%. Round half up to a cent. Cap fixed fees at the gross amount. A missing rate puts the earning on hold. Fee changes require an admin reason and an unbatched order. |
| Payout | The owner selects a verified account and requests eligible orders in a seven-day or calendar-month UTC window. An admin approves or rejects. Only an approved request can become paid or failed. Payment is confirmed externally and the unique reference is recorded here. |
| Duplicate prevention | Lock the shop and eligible rows, then reserve each earning in the same transaction as the payout. Failure or rejection releases the reservation. Historical payout items survive, so use the current reservation and payout state for balances. |
| Audit | Staff, application, commission and payout histories store the acting user. Admin events provide request correlation. Polymorphic audit targets and replacement order IDs are application-managed. |

### Operating example

An order has LKR 1,000 in goods and LKR 100 delivery. The customer returns LKR 200 of goods. The rider collects LKR 900. A hypothetical 10% commission applies to LKR 800, giving LKR 80 commission and LKR 720 net earnings. The owner may request payout once the partial return is resolved.

### Review evidence and sign-off

- [API scenarios](../backend/api/test/vendor-accounts.test.mjs) cover access, application versions, failed transfers and concurrent reservation.
- [Application review](../test-ui/shop-application.test.mjs) and [payout handoff](../test-ui/vendor-accounts.test.mjs) exercise both dashboards.
- Product owner review is open for the fee basis, rounding, time windows, role privileges and document policy.
- Finance review is open for provider references, external reconciliation and authorization to mark payments complete. No payment provider or document vault is connected.

### Rollout

Back up before migrating. Pause writes during schema changes and backfill. Apply through migration 017 before starting the new API and deploy the matching dashboards together. Reconcile existing owners, historical commissions and provider references before authorizing any payout. The down migration removes new history and staff permissions. Restore a matched backup if rollback must preserve those records.
