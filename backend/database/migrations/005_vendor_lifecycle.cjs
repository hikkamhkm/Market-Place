exports.up = async (db) => {
  await db.raw(`
    ALTER TABLE users
      ADD COLUMN vendor_status ENUM('pending','approved','rejected','suspended') NULL,
      ADD COLUMN vendor_status_reason VARCHAR(500) NULL,
      ADD COLUMN vendor_status_changed_by CHAR(36) NULL,
      ADD COLUMN vendor_status_changed_at DATETIME(3) NULL,
      ADD INDEX users_vendor_status (role, vendor_status),
      ADD CONSTRAINT users_vendor_status_actor_fk FOREIGN KEY (vendor_status_changed_by) REFERENCES users(id)
  `);
  await db.raw(`UPDATE users SET vendor_status = CASE WHEN active THEN 'approved' ELSE 'pending' END WHERE role = 'shop'`);
};

exports.down = async (db) => {
  await db.raw('ALTER TABLE users DROP FOREIGN KEY users_vendor_status_actor_fk');
  await db.raw('ALTER TABLE users DROP INDEX users_vendor_status');
  await db.raw('ALTER TABLE users DROP COLUMN vendor_status_changed_at, DROP COLUMN vendor_status_changed_by, DROP COLUMN vendor_status_reason, DROP COLUMN vendor_status');
};
