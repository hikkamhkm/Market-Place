# Vendor Ownership and Authorization Notes

## Scope

These notes define the ownership boundary for vendor onboarding and vendor-managed catalog data. The existing onboarding, approval, inventory, pricing, and cross-vendor authorization behavior remains unchanged.

## Current ownership model

```text
User (role = shop)
  └── location_memberships
        └── Shop location (kind = shop)
              └── location_products
                    └── Product
```

The current implementation uses the vendor's approved shop location as the ownership boundary:

- A pending vendor has an inactive account and cannot manage catalog data.
- Admin approval activates the vendor, creates a shop location, and creates the vendor's location membership.
- A shop vendor may access only shop locations where `location_memberships.user_id` matches the signed-in user.
- Inventory, price, active status, and inventory events are scoped by `location_id`.
- Admin access is limited by the existing role rules; a shop vendor cannot use admin endpoints.

## Catalog ownership requirements

The following ownership rules apply to future catalog extensions:

| Entity | Owner boundary | Required access rule |
|---|---|---|
| Product | Approved shop location | Vendor can read or change only products linked to its managed location |
| Variant | Parent product and approved shop location | Vendor must own the parent product before reading or changing a variant |
| Inventory | Shop location + product/variant | Every read and write must verify the vendor's location membership |
| Pricing | Shop location + product/variant | Price changes must be scoped to the vendor's managed location |
| Media | Shop location + product/variant | Vendor can upload, replace, list, or delete only media attached to owned catalog data |
| Audit event | Shop location + actor | Record the acting user and owned location for catalog changes |

Products and variants must not become globally writable merely because their identifiers are known. Every endpoint must resolve the parent product/variant through the signed-in vendor's managed shop location before performing the operation.

## Authorization rules

1. `pending` and `rejected` vendors cannot access vendor catalog management.
2. Only `approved` vendors with an active shop membership can manage catalog data.
3. A vendor must never select an arbitrary `location_id` to gain access; the backend must verify membership for that location.
4. A vendor must not be able to move a product, variant, inventory row, price, or media record to another vendor's location.
5. Cross-vendor reads and writes must return the existing safe not-found/forbidden behavior used by the API.
6. Admin-only review and shop-management endpoints remain restricted to the `admin` role.
7. Frontend hiding is not an authorization control; all ownership checks belong in the API and database queries.

## Variants and media: implementation boundary

Categories, variants, and media are now represented by additive database tables. Existing product, inventory, pricing, and approval routes remain unchanged while the management API is extended.

- `categories`: hierarchical category names with optional `parent_id` and unique slugs.
- `product_variants`: parent product/location reference, vendor-scoped SKU, name, price, stock, reserved stock, and active status.
- `product_media`: product/variant reference, URL, thumbnail URL, display order, and creation timestamp.
- Variant inventory and pricing remain location-scoped, following the existing `location_products` ownership pattern.
- Media uploads must validate size/type, use generated storage names, and avoid exposing local filesystem paths.
- New routes must call the existing location ownership check before querying or mutating variants or media.

No existing product, inventory, pricing, or approval route should be weakened to support these extensions.

## Verification expectations

Add negative authorization tests for each new catalog resource:

- Vendor A cannot read Vendor B's variants or media.
- Vendor A cannot update or delete Vendor B's variants or media.
- A pending or rejected vendor cannot create or modify catalog data.
- An approved vendor can manage its own product, variant, inventory, price, and media records.
- Admin review behavior and existing inventory isolation continue to pass.
