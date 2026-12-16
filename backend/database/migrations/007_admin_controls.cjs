exports.up = async (db) => {
  await db.raw(`
    CREATE TABLE IF NOT EXISTS admin_audit_events (
      id CHAR(36) PRIMARY KEY,
      actor_id CHAR(36) NOT NULL,
      action VARCHAR(80) NOT NULL,
      entity_type VARCHAR(40) NOT NULL,
      entity_id CHAR(36) NOT NULL,
      reason VARCHAR(500) NULL,
      details JSON NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX audit_entity (entity_type, entity_id, created_at),
      INDEX audit_actor (actor_id, created_at),
      FOREIGN KEY (actor_id) REFERENCES users(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  await db.raw(`
    CREATE TABLE IF NOT EXISTS admin_issues (
      id CHAR(36) PRIMARY KEY,
      reporter_id CHAR(36) NOT NULL,
      entity_type VARCHAR(40) NOT NULL,
      entity_id CHAR(36) NOT NULL,
      title VARCHAR(160) NOT NULL,
      description VARCHAR(1000) NOT NULL,
      status ENUM('open','in_progress','resolved','closed') NOT NULL DEFAULT 'open',
      resolution VARCHAR(1000) NULL,
      assigned_to CHAR(36) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX issues_status (status, created_at),
      FOREIGN KEY (reporter_id) REFERENCES users(id),
      FOREIGN KEY (assigned_to) REFERENCES users(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
};

exports.down = async (db) => {
  await db.schema.dropTableIfExists('admin_issues');
  await db.schema.dropTableIfExists('admin_audit_events');
};
