// New tables use the same default charset as the existing CHAR(36) foreign keys.
const tables = {
  vendor_profiles: `
    location_id CHAR(36) PRIMARY KEY, legal_name VARCHAR(160) NOT NULL,
    registration_ref VARCHAR(100), phone VARCHAR(25), district VARCHAR(100),
    updated_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
    FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE`,
  staff_invitations: `
    id CHAR(36) PRIMARY KEY, location_id CHAR(36) NOT NULL, email VARCHAR(254) NOT NULL,
    token_hash CHAR(64) NOT NULL UNIQUE, staff_role ENUM('manager','employee') NOT NULL,
    can_inventory BOOLEAN NOT NULL, can_pack BOOLEAN NOT NULL,
    invited_by CHAR(36) NOT NULL, expires_at DATETIME(3) NOT NULL,
    status ENUM('pending','accepted','revoked') NOT NULL DEFAULT 'pending',
    FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
    FOREIGN KEY (invited_by) REFERENCES users(id)`,
  staff_events: `
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, location_id CHAR(36) NOT NULL,
    actor_id CHAR(36) NOT NULL, member_id CHAR(36), invitation_id CHAR(36),
    action ENUM('invited','accepted','revoked','updated','removed') NOT NULL,
    details JSON, created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
    FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE,
    FOREIGN KEY (actor_id) REFERENCES users(id), FOREIGN KEY (member_id) REFERENCES users(id),
    FOREIGN KEY (invitation_id) REFERENCES staff_invitations(id) ON DELETE CASCADE`,
  application_versions: `
    user_id CHAR(36) NOT NULL, version INT UNSIGNED NOT NULL,
    shop_name VARCHAR(120) NOT NULL, pickup_address VARCHAR(300) NOT NULL,
    submitted_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3), PRIMARY KEY(user_id,version),
    FOREIGN KEY(user_id) REFERENCES shop_applications(user_id) ON DELETE CASCADE`,
  verification_documents: `
    user_id CHAR(36) NOT NULL, version INT UNSIGNED NOT NULL,
    kind ENUM('identity','registration','address','payout') NOT NULL,
    file_ref VARCHAR(180) NOT NULL, expires_on DATE,
    status ENUM('pending','verified','invalid') NOT NULL DEFAULT 'pending',
    checked_by CHAR(36), checked_at DATETIME(3), PRIMARY KEY(user_id,version,kind),
    FOREIGN KEY(user_id,version) REFERENCES application_versions(user_id,version) ON DELETE CASCADE,
    FOREIGN KEY(checked_by) REFERENCES users(id)`,
  approval_decisions: `
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, user_id CHAR(36) NOT NULL,
    version INT UNSIGNED NOT NULL, reviewer_id CHAR(36) NOT NULL,
    decision ENUM('approved','rejected','reopened') NOT NULL, reason VARCHAR(500) NOT NULL,
    decided_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
    FOREIGN KEY(user_id,version) REFERENCES application_versions(user_id,version) ON DELETE CASCADE,
    FOREIGN KEY(reviewer_id) REFERENCES users(id)`,
  commission_rules: `
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, location_id CHAR(36) NOT NULL,
    kind ENUM('percent','fixed') NOT NULL, rate INT UNSIGNED NOT NULL,
    created_by CHAR(36) NOT NULL, reason VARCHAR(500) NOT NULL,
    created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
    CHECK(kind='fixed' OR rate<=10000), UNIQUE(location_id,id),
    FOREIGN KEY(location_id) REFERENCES locations(id), FOREIGN KEY(created_by) REFERENCES users(id)`,
  payout_accounts: `
    id CHAR(36) PRIMARY KEY, location_id CHAR(36) NOT NULL, holder VARCHAR(160) NOT NULL,
    provider_ref VARCHAR(100) NOT NULL, last_four CHAR(4) NOT NULL,
    created_by CHAR(36) NOT NULL, verified_by CHAR(36), verified_at DATETIME(3),
    created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3), UNIQUE(location_id,id),
    FOREIGN KEY(location_id) REFERENCES locations(id), FOREIGN KEY(created_by) REFERENCES users(id),
    FOREIGN KEY(verified_by) REFERENCES users(id)`,
  vendor_payouts: `
    id CHAR(36) PRIMARY KEY, location_id CHAR(36) NOT NULL, account_id CHAR(36) NOT NULL,
    period_start DATE NOT NULL, period_end DATE NOT NULL, cadence ENUM('weekly','monthly') NOT NULL,
    amount_minor BIGINT UNSIGNED NOT NULL, status ENUM('pending','approved','paid','failed','rejected') NOT NULL,
    payment_ref VARCHAR(120) UNIQUE, created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
    UNIQUE(location_id,id), CHECK(period_end>period_start AND amount_minor>0),
    FOREIGN KEY(location_id,account_id) REFERENCES payout_accounts(location_id,id)`,
  vendor_earnings: `
    order_id CHAR(36) PRIMARY KEY, location_id CHAR(36) NOT NULL,
    rule_id BIGINT UNSIGNED, gross_minor BIGINT UNSIGNED NOT NULL,
    fee_minor BIGINT UNSIGNED, payout_id CHAR(36), earned_at DATETIME(3) NOT NULL,
    CHECK(fee_minor<=gross_minor), INDEX balance(location_id,earned_at),
    FOREIGN KEY(order_id,location_id) REFERENCES orders(id,location_id),
    FOREIGN KEY(location_id,rule_id) REFERENCES commission_rules(location_id,id),
    FOREIGN KEY(location_id,payout_id) REFERENCES vendor_payouts(location_id,id)`,
  commission_adjustments: `
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, order_id CHAR(36) NOT NULL,
    previous_minor BIGINT UNSIGNED, revised_minor BIGINT UNSIGNED NOT NULL,
    actor_id CHAR(36) NOT NULL, reason VARCHAR(500) NOT NULL,
    created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
    FOREIGN KEY(order_id) REFERENCES vendor_earnings(order_id), FOREIGN KEY(actor_id) REFERENCES users(id)`,
  payout_events: `
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, payout_id CHAR(36) NOT NULL,
    actor_id CHAR(36) NOT NULL, status ENUM('pending','approved','paid','failed','rejected') NOT NULL,
    reason VARCHAR(500) NOT NULL, created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
    FOREIGN KEY(payout_id) REFERENCES vendor_payouts(id), FOREIGN KEY(actor_id) REFERENCES users(id)`,
  payout_items: `
    payout_id CHAR(36) NOT NULL, order_id CHAR(36) NOT NULL, amount_minor BIGINT UNSIGNED NOT NULL,
    PRIMARY KEY(payout_id,order_id), FOREIGN KEY(payout_id) REFERENCES vendor_payouts(id),
    FOREIGN KEY(order_id) REFERENCES vendor_earnings(order_id)`,
};

exports.up = async db => {
  if (!await db.schema.hasColumn('location_memberships','staff_role')) {
    await db.raw(`ALTER TABLE location_memberships
      ADD staff_role ENUM('owner','manager','employee') NOT NULL DEFAULT 'owner',
      ADD can_inventory BOOLEAN NOT NULL DEFAULT TRUE, ADD can_pack BOOLEAN NOT NULL DEFAULT TRUE`);
  }
  for (const [name,columns] of Object.entries(tables)) {
    await db.raw(`CREATE TABLE IF NOT EXISTS ${name} (${columns}) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  }
  await db.raw(`INSERT INTO vendor_profiles(location_id,legal_name)
    SELECT id,name FROM locations WHERE kind='shop' AND id NOT IN (SELECT location_id FROM vendor_profiles)`);
  await db.raw(`INSERT INTO application_versions(user_id,version,shop_name,pickup_address,submitted_at)
    SELECT user_id,1,shop_name,pickup_address,submitted_at FROM shop_applications
    WHERE user_id NOT IN (SELECT user_id FROM application_versions)`);
  await db.raw(`INSERT INTO approval_decisions(user_id,version,reviewer_id,decision,reason,decided_at)
    SELECT a.user_id,1,a.reviewed_by,a.status,COALESCE(u.vendor_status_reason,'Legacy decision - see original audit record'),a.reviewed_at
    FROM shop_applications a JOIN users u ON u.id=a.user_id WHERE a.status<>'pending'
    AND a.reviewed_by IS NOT NULL AND a.user_id NOT IN (SELECT user_id FROM approval_decisions)`);
  await db.raw(`INSERT INTO vendor_earnings(order_id,location_id,gross_minor,earned_at)
    SELECT o.id,o.location_id,o.subtotal_minor-COALESCE(s.credit_minor,0),o.updated_at
    FROM orders o JOIN locations l ON l.id=o.location_id LEFT JOIN delivery_settlements s ON s.order_id=o.id
    WHERE l.kind='shop' AND o.status='delivered' AND o.cash_status='collected'
    AND o.id NOT IN (SELECT order_id FROM vendor_earnings)`);
};

exports.down = async db => {
  for (const table of Object.keys(tables).reverse()) await db.schema.dropTableIfExists(table);
  await db.raw('ALTER TABLE location_memberships DROP staff_role, DROP can_inventory, DROP can_pack');
};
