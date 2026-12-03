# Engineering practices

This assessment uses the IDs in [SOFTWARE_ENGINEERING_STANDARDS.md](../SOFTWARE_ENGINEERING_STANDARDS.md).
Ranges are inclusive. Recommended practices guide the relevant work as it arises.
They do not represent separate infrastructure or implementation work.

## Required for the MVP

- **002–003, 005–007, 010, 016–017** cover simple, consistent modules and reviewable business rules.
- **021–024, 026–027, 034–038, 113, 116, 120, 129–130** protect input, checkout, storage, and concurrent transitions. Verify with invalid requests, parallel checkout, and database constraints.
- **041–050, 058–059, 085, 134, 136–138** cover identity, tenant access, sensitive data, dependency integrity, audits, and cash collection. Verify role and resource ownership, redaction, and cash status transitions.
- **061, 065, 081, 088, 091, 095, 098–099, 111, 141–147** cover source control, isolated environments, logs, API semantics, acceptance, approval, and review.
- **101–102, 105, 107, 110** cover accessible, responsive forms and actionable UI states.

## Recommended

**001, 004, 008–009, 011, 013, 015, 018, 020, 028, 031–033, 051–053, 055–056, 060, 062–063, 069, 073, 078, 086–087, 092, 094, 096–097, 100, 103–104, 106, 108–109, 112, 131, 148.**

Use these for focused shared code, API-first development, targeted tests, reproducibility, pilot usability, and maintenance. Prepare Unicode and locale-aware formatting. Confirm translated UI coverage before a multilingual launch.

## Deferred until a specific need

- **012, 014, 019, 025, 029–030, 070–072, 074–077, 083, 119, 122–123, 127–128, 132** need measured load, change friction, contention, or a durable integration.
- **039–040, 064, 066–068, 082, 084, 089, 139–140** apply to deployment and operation. Before a pilot, prove backup restore and migration recovery, check health and monitoring, and agree on owners and recovery objectives. Use containers or infrastructure automation when deployment calls for them.
- **054, 057, 090, 133** apply when there is an observed regression or incident or an agreed performance target.
- **114, 117–118** apply when a third-party integration is in scope. For online payment, extend **137** with provider verification and reconciliation.

## Inapplicable to the current MVP

**079–080, 093, 115, 121, 124–126, 135.** The MVP uses a single transactional database, same-origin browser dashboard routing, and no uploads. No optional remote service or sprint workflow is required.

## Expo build dependencies

The root manifest overrides the Expo toolchain's `glob`, `minimatch`, and Zod versions to pick up security fixes. Install from the lockfile with `npm ci` and rerun the audit and Expo builds after dependency changes. Remove each override once Expo declares a patched compatible version. In npm workspaces, `npm ls` can report successfully installed override versions as invalid. [npm workspace override issue](https://github.com/npm/cli/issues/9514)
