const { randomUUID } = require('node:crypto');

exports.up = async (db) => {
  await db.raw("ALTER TABLE orders MODIFY status ENUM('placed','packing','ready','picked_up','out_for_delivery','delivered','cancelled','delivery_failed','returned') NOT NULL");
  await db.raw("ALTER TABLE order_events MODIFY status ENUM('placed','packing','ready','picked_up','out_for_delivery','delivered','cancelled','delivery_failed','returned') NOT NULL");
  await db.raw(`
    CREATE TABLE IF NOT EXISTS delivery_attempts (
      id CHAR(36) PRIMARY KEY, order_id CHAR(36) NOT NULL, rider_id CHAR(36) NOT NULL,
      attempt_number INT NOT NULL, outcome ENUM('delivered','failed') NOT NULL,
      recipient_name VARCHAR(160) NULL, notes VARCHAR(1000) NULL, failure_reason VARCHAR(500) NULL,
      photo_url VARCHAR(500) NULL, signature_url VARCHAR(500) NULL,
      latitude DECIMAL(10,7) NULL, longitude DECIMAL(10,7) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      UNIQUE KEY delivery_attempt_order_number (order_id, attempt_number),
      INDEX delivery_attempt_order (order_id, created_at),
      FOREIGN KEY (order_id) REFERENCES orders(id), FOREIGN KEY (rider_id) REFERENCES users(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  await db.raw(`
    CREATE TABLE IF NOT EXISTS delivery_attempt_items (
      id CHAR(36) PRIMARY KEY, attempt_id CHAR(36) NOT NULL, product_id CHAR(36) NOT NULL,
      ordered_quantity INT NOT NULL, delivered_quantity INT NOT NULL, returned_quantity INT NOT NULL DEFAULT 0,
      reason VARCHAR(500) NULL, FOREIGN KEY (attempt_id) REFERENCES delivery_attempts(id),
      UNIQUE KEY delivery_attempt_product (attempt_id, product_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  await db.raw(`
    CREATE TABLE IF NOT EXISTS delivery_issue_attachments (
      id CHAR(36) PRIMARY KEY, attempt_id CHAR(36) NOT NULL, url VARCHAR(500) NOT NULL,
      attachment_type ENUM('photo','document','other') NOT NULL DEFAULT 'photo',
      FOREIGN KEY (attempt_id) REFERENCES delivery_attempts(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
};

exports.down = async (db) => {
  await db.schema.dropTableIfExists('delivery_issue_attachments');
  await db.schema.dropTableIfExists('delivery_attempt_items');
  await db.schema.dropTableIfExists('delivery_attempts');
};
