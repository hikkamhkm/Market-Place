# Marketplace - Hikkam Requirements Draft

This draft covers vendor operations, admin controls, delivery and auditability. It describes proposed requirements pending product approval. Priorities are Must Have (P0), Should Have (P1) and Could Have (P2).

For the current implementation, see the [API reference](openapi.json), [ER diagram](VENDOR_ER_MODEL.md) and [data dictionary](VENDOR_DATA_DICTIONARY.md). Document verification currently uses external references. Payout confirmation records an external transfer.

## 1. Assumptions and business rules

1. A vendor owns only its approved shop, products, variants, inventory, pricing and media.
2. Vendors cannot read or modify another vendor's data.
3. Admins may moderate vendor and catalog data, but every mutation requires an audit event.
4. A vendor must be approved before it can publish products or accept orders.
5. A suspended vendor cannot publish, update catalog data or receive new orders.
6. An order has one active rider assignment at a time.
7. Delivery status changes must follow the defined state machine.
8. Proof metadata may use secure URLs during development; production file storage and scanning are required before launch.
9. Partial delivery requires delivered and returned quantities to be non-negative and not exceed the ordered quantity.
10. Refund or replacement policy for partial delivery requires product-owner approval before production launch.

## 2. Vendor requirements

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| VEN-001 | Vendor can submit an application with identity, shop and contact details. | P0 | Valid applications are stored with `pending` status; invalid fields are rejected. |
| VEN-002 | Admin can approve or reject an application with a mandatory reason. | P0 | Status, actor, timestamp and reason are recorded. |
| VEN-003 | Vendor documents must be validated before approval. | P0 | Required document types, expiry and verification result are stored. |
| VEN-004 | Approved vendor can manage only its own products, variants, pricing, inventory and media. | P0 | Cross-vendor read/write requests return an authorization error. |
| VEN-005 | Admin can suspend and reactivate a vendor with a reason. | P0 | Suspended vendors cannot publish or receive new orders; reactivation restores permitted access. |
| VEN-006 | Vendor lifecycle changes notify the vendor. | P1 | Approval, rejection, suspension and reactivation produce an in-app/email notification event. |
| VEN-007 | Vendor performance rules are measurable. | P1 | Cancellation, fulfilment and quality metrics are recorded and threshold breaches are reviewable. |
| VEN-008 | Vendor can see its own application and performance status. | P1 | Vendor cannot see private admin notes or other vendors' records. |

### Vendor policy details

#### Application validation rules

- The legal/business name, owner name, email, phone number, operating address and delivery district are required.
- Email and phone values must be normalized and unique for an active vendor application.
- A duplicate pending or approved application for the same business identity is rejected.
- The application must identify the shop owner and the shop location before submission.
- Invalid contact formats, missing required fields and unsupported characters return field-level errors.
- The applicant can edit a rejected application only after it is reopened by an admin.

#### Required documents and verification

The following documents are required before approval:

| Document | Required data | Verification rule |
|---|---|---|
| Government identity document | Document number, holder name, expiry date and secure file reference | Holder name must match the application owner and the document must not be expired. |
| Business registration | Registration number, legal name, expiry/renewal date and secure file reference | Registration number and legal name must match the submitted business details. |
| Address or location proof | Address, issue date and secure file reference | Address must match the registered shop or include an admin-approved explanation. |
| Bank or payout details | Account holder and masked account reference | Account holder must match the approved vendor or approved business entity. |

Documents must have an allowed file type, size limit, malware-scan result and access-controlled storage reference. The application remains `pending` until all required documents are verified or an admin records an approved exception.

#### Approval and rejection reason standards

- Approval requires a structured decision reason selected from `documents_verified`, `business_verified`, `location_verified` or `admin_exception`.
- Rejection requires at least one reason code: `missing_document`, `invalid_document`, `identity_mismatch`, `duplicate_business`, `unsupported_location`, `failed_verification` or `policy_violation`.
- A rejection must include a human-readable explanation and the correction requested from the vendor.
- Admin decisions store the decision maker, decision time, reason code, explanation and affected application version.
- Vendors must not receive private admin notes or internal fraud-review details.

#### Suspension triggers and duration

Suspension may be triggered by:

- Expired or fraudulent verification documents.
- Repeated policy violations or unauthorized catalog content.
- Unsafe, illegal or prohibited products.
- Repeated order cancellation or fulfilment failures above the approved threshold.
- Fraud, abuse, account compromise or a legal/compliance request.

Every suspension requires a reason code, explanation, effective time, review date and approving admin. The default maximum suspension is 30 days; longer suspension requires a second admin approval. Permanent removal requires an explicit `terminated` decision and cannot be represented as a normal temporary suspension. A suspended vendor may complete already accepted orders only when an admin explicitly allows it.

#### Vendor notifications

The system must create an in-app notification and an email notification event for:

- Application submitted and received.
- Application approved.
- Application rejected, including the correction reason.
- Vendor suspended, including effective time and review date.
- Vendor reactivated.
- Document expiring within 30 days and document verification failure.
- Performance threshold warning and admin escalation.

Notification delivery failures must be logged and retried without changing the vendor decision state.

#### Vendor performance rules

Performance is calculated over the previous 30 days and displayed to the vendor and admin:

| Metric | Warning threshold | Review/suspension threshold |
|---|---:|---:|
| Vendor-initiated order cancellation rate | 5% | 10% |
| Packing/fulfilment failure rate | 5% | 10% |
| Delivery issue rate attributable to vendor | 5% | 10% |
| Confirmed policy violations | 1 | 3 within 30 days |

Metrics exclude cancellations caused by customer request, platform outage or admin-approved exceptions. A warning creates a performance notification. A review threshold creates an admin issue and requires a documented decision; it does not automatically suspend a vendor without admin review.

## 3. Admin requirements

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| ADM-001 | Admin permissions are separated by role or capability. | P0 | Catalog, vendor, delivery and audit permissions can be granted independently. |
| ADM-002 | Admin can moderate vendors, categories, products, variants and media. | P0 | Each moderation action validates authorization and records an audit event. |
| ADM-003 | Admin approval SLA is configurable. | P1 | Applications exceeding the SLA are visible in an escalation queue. |
| ADM-004 | Admin can create, assign, update and resolve operational issues. | P0 | Issue status transitions and resolution notes are validated and audited. |
| ADM-005 | Admin can perform bulk actions with confirmation. | P1 | Bulk operations validate every target and report successful and failed items. |
| ADM-006 | Admin can assign riders, retry delivery and confirm returns with a reason. | P0 | Only valid order states permit each action. |
| ADM-007 | Admin can search and export operational records. | P1 | Results are permission-scoped and exports include filters and generation time. |

### Admin control rules

| Admin role | Allowed scope |
|---|---|
| Platform Admin | Full vendor, catalog, delivery, user and configuration control. |
| Vendor Admin | Vendor applications, verification, suspension and reactivation; no platform configuration. |
| Catalog Admin | Categories, products, variants, media and catalog moderation. |
| Delivery Admin | Rider assignment, delivery retry, return confirmation and delivery issue handling. |
| Audit Viewer | Read-only audit search and export; no business-data mutation. |

- Vendor approval SLA: initial review within 2 business days after all required documents are submitted.
- Verification failure or missing documents pauses the SLA until the vendor responds.
- SLA breach creates an escalation issue assigned to the relevant admin lead.
- Escalation levels are: queue warning, admin-lead review, platform-admin decision and compliance review.
- Bulk approval, rejection, suspension and catalog actions require explicit confirmation, a common reason and a preview of affected records.
- Bulk operations validate every record independently and return success/failure results without partially hiding failures.
- Bulk suspension and rejection cannot be used for more than 100 records in one request; larger operations require a reviewed batch job.
- Audit records are retained online for 24 months and archived for 5 years unless legal policy requires longer retention.
- Audit exports are CSV/JSON, permission-scoped, include filter parameters, generated-at time and exporting actor, and are themselves audited.
- Audit records are append-only; application users cannot update or delete them. Integrity hashes or equivalent tamper-evidence must detect modification.

## 4. Delivery requirements

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| DEL-001 | Delivery follows `ready -> out_for_delivery -> delivered` or a failure/return path. | P0 | Invalid state transitions are rejected. |
| DEL-002 | Admin assigns an active rider using defined assignment rules. | P0 | Inactive riders cannot be assigned; only one active assignment exists per order. |
| DEL-003 | Delivery priority and time windows are configurable. | P1 | Queue ordering considers priority and promised window. |
| DEL-004 | Rider records pickup, delivery, failure and return information. | P0 | Each attempt stores actor, timestamp, outcome and reason where applicable. |
| DEL-005 | Successful delivery requires recipient name and configured proof fields. | P0 | Missing mandatory proof is rejected with a validation error. |
| DEL-006 | Delivery supports photo, signature and GPS metadata. | P0 | Valid URLs and coordinate ranges are accepted; invalid values are rejected. |
| DEL-007 | Partial deliveries record delivered and returned quantities. | P0 | Quantities cannot exceed the ordered amount; refund/replacement outcome is recorded. |
| DEL-008 | Failed delivery has retry limits and escalation. | P1 | After the configured limit, the order is escalated for admin decision. |
| DEL-009 | Customers receive status notifications. | P1 | Assignment, out-for-delivery, delivered and failed events create notification events. |
| DEL-010 | Cash collection is reconciled with delivery completion. | P0 | Cash status, collected amount, actor and reconciliation result are recorded. |
| DEL-011 | Rider location tracking is supported only with explicit consent and retention rules. | P2 | Location collection can be disabled and retained data is access-controlled. |

### Delivery operating rules

- Only an active rider who is available for the delivery district can be assigned.
- A rider cannot access or act on an order that is not assigned to that rider.
- Assignment priority is: overdue orders, promised delivery window, paid/priority service, then oldest ready order.
- Each order receives a promised delivery window when it becomes ready; the customer sees the window and any later change.
- A rider must record pickup before an order can enter `out_for_delivery`.
- A delivery is considered late when the current time exceeds the promised window end by 15 minutes.
- Late orders create a delivery issue and notify the delivery admin; orders late by 30 minutes escalate to the platform admin.
- Rider GPS is collected only while the rider is on an active delivery, with consent, encrypted transport and a maximum 30-day retention period.
- Customer notifications are generated for: order ready, rider assigned, out for delivery, delayed, delivered, failed delivery, returned and refund/replacement decision.
- Successful delivery requires recipient name. At least one configured proof method (signature, photo or GPS) is required for high-value or flagged orders; the policy is configurable.
- Cash reconciliation records expected amount, collected amount, difference, rider, timestamp, order and reconciliation decision. Any difference creates an admin issue.
- For partial delivery, the customer receives either a refund for undelivered quantity or a replacement order according to the selected policy. The decision, amount, approver and customer notification are recorded.
- Default failed-delivery retry limit is 2 attempts. After the limit, the order must be returned or escalated to an admin; further retry requires an explicit admin reason.

## 5. Auditability requirements

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| AUD-001 | Every privileged mutation creates an audit event. | P0 | Event includes actor, role, action, entity, reason, timestamp and request ID. |
| AUD-002 | Audit events are append-only and tamper-evident. | P1 | Application users cannot update or delete events; integrity checks detect changes. |
| AUD-003 | Audit retention and archival period are configurable. | P1 | Events remain searchable for the configured period and archive policy is documented. |
| AUD-004 | Admin can filter and export audit events. | P1 | Filters include actor, action, entity, date range and result status. |
| AUD-005 | Suspicious activity can trigger an alert. | P1 | Repeated denied access, bulk mutations or unusual admin actions create an alert. |
| AUD-006 | Audit reviews are scheduled and assignable. | P2 | Review status, reviewer, findings and follow-up actions are recorded. |

### Audit operating rules

Every privileged audit event must include: event ID, request ID, actor ID, actor role, action, entity type, entity ID, before/after summary where safe, reason, result, IP/device metadata where available and UTC timestamp. Sensitive values and credentials must never be stored in the audit payload.

- Audit search filters: date range, actor, role, action, entity type, entity ID, result and request ID.
- Audit exports use the same permission scope as the search screen and have a maximum page/batch size.
- Repeated denied access, unusual bulk changes, changes outside normal admin hours and repeated failed approvals create suspicious-activity alerts.
- Audit review is monthly for normal activity and immediate for high-severity alerts. Each review has an owner, due date, finding, resolution and closure approval.

## 6. Non-functional requirements

| ID | Requirement | Priority | Acceptance criteria |
|---|---|---|---|
| NFR-001 | API p95 response time is under 500 ms for normal reads. | P1 | Measured in a production-like environment at agreed load. |
| NFR-002 | Service availability target is 99.5% monthly. | P1 | Uptime monitoring excludes approved maintenance windows. |
| NFR-003 | Database backups and restore procedures are automated. | P0 | A restore drill demonstrates the agreed RPO and RTO. |
| NFR-004 | Target RPO is 15 minutes and target RTO is 2 hours. | P1 | Recovery test meets both targets. |
| NFR-005 | Authentication and API security are enforced. | P0 | Password policy, session expiry, rate limiting, authorization and secure secrets are configured. |
| NFR-006 | Personal data has retention and deletion rules. | P0 | Data inventory, retention period and deletion/anonymization process are documented. |
| NFR-007 | Uploads are restricted and scanned. | P0 | File type, size, content validation and malware scan occur before availability. |
| NFR-008 | Web and mobile interfaces meet accessibility basics. | P1 | Keyboard navigation, labels, contrast and error messaging are tested. |
| NFR-009 | Supported browsers and mobile platforms are documented. | P1 | Supported versions pass smoke tests before release. |
| NFR-010 | Logs, metrics and alerts cover API, database, jobs and security events. | P1 | Operators can correlate requests using a request ID and receive actionable alerts. |
| NFR-011 | Production deployment is repeatable and scalable. | P1 | Environment configuration, migrations, health checks and rollback steps are documented. |

### Non-functional targets and controls

- Performance target: p95 API read latency below 500 ms and p95 mutation latency below 800 ms under the agreed baseline load.
- Availability target: 99.5% monthly for the API, excluding approved maintenance windows.
- Database backups run at least every 15 minutes for transaction logs and daily for full backups. Restore tests run quarterly.
- Recovery targets are RPO 15 minutes and RTO 2 hours.
- Authentication requires a strong password policy, secure password hashing, session expiry after 12 hours of inactivity, refresh-token revocation and rate limiting for login and sensitive actions.
- Personal data is classified, access-controlled, encrypted in transit and at rest where supported, and retained only for the approved business/legal period. Deletion or anonymization requests must be traceable.
- Uploads accept only approved MIME types, enforce a maximum size of 10 MB per file, randomize storage names, scan for malware and reject files that fail validation.
- Accessibility target: keyboard navigation, visible focus, labels for form controls, readable contrast, screen-reader-friendly status/error messages and touch targets suitable for mobile.
- Supported clients must be documented and smoke-tested for the current Chrome, Edge, Safari and Firefox releases plus the supported Android and iOS versions.
- Logs must include request ID, service, severity, timestamp and safe error context. Metrics cover latency, error rate, database health, queue depth, login failures and delivery failures.
- Alerts must have an owner, severity, threshold, runbook link and recovery notification.
- Production deployment requires versioned migrations, health/readiness checks, environment-specific secrets, rollback instructions and a scaling plan for API workers and database capacity.

## 7. Open decisions before production implementation

- Required vendor document types and verification provider.
- Admin role names and permission matrix.
- Approval, suspension, retry and escalation time limits.
- Delivery time-window and rider-priority policy.
- Partial-delivery refund versus replacement policy.
- Notification provider and message templates.
- File-storage provider, upload limits and malware-scanning provider.
- Final RPO/RTO, retention periods and supported browser/mobile versions.
