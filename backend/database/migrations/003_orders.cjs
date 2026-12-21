exports.up = async (db) => {
  await db.raw(`
    CREATE TABLE IF NOT EXISTS orders (
      id CHAR(36) PRIMARY KEY,
      customer_id CHAR(36) NOT NULL,
      location_id CHAR(36) NOT NULL,
      delivery_area_id CHAR(36) NOT NULL,
      delivery_area_name VARCHAR(120) NOT NULL,
      pickup_address VARCHAR(300) NOT NULL,
      delivery_address VARCHAR(300) NOT NULL,
      contact_phone VARCHAR(25) NOT NULL,
      status ENUM('placed','packing','ready','picked_up','out_for_delivery','delivered','cancelled','delivery_failed','returned') NOT NULL,
      cash_status ENUM('due','collected','void') NOT NULL,
      subtotal_minor BIGINT UNSIGNED NOT NULL,
      fee_minor INT UNSIGNED NOT NULL,
      total_minor BIGINT UNSIGNED NOT NULL,
      checkout_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
      request_hash CHAR(64) NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      UNIQUE (customer_id, checkout_key),
      UNIQUE (id, location_id),
      INDEX orders_customer_date (customer_id, created_at, id),
      INDEX orders_location_queue (location_id, status, created_at, id),
      FOREIGN KEY (customer_id) REFERENCES users(id),
      FOREIGN KEY (location_id) REFERENCES locations(id),
      FOREIGN KEY (delivery_area_id) REFERENCES delivery_areas(id),
      CHECK (total_minor = subtotal_minor + fee_minor)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  await db.raw(`
    CREATE TABLE IF NOT EXISTS order_items (
      order_id CHAR(36) NOT NULL,
      location_id CHAR(36) NOT NULL,
      product_id CHAR(36) NOT NULL,
      name VARCHAR(160) NOT NULL,
      unit VARCHAR(40) NOT NULL,
      quantity SMALLINT UNSIGNED NOT NULL,
      price_minor INT UNSIGNED NOT NULL,
      PRIMARY KEY (order_id, product_id),
      FOREIGN KEY (order_id, location_id) REFERENCES orders(id, location_id),
      FOREIGN KEY (location_id, product_id) REFERENCES location_products(location_id, product_id),
      CHECK (quantity BETWEEN 1 AND 99)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  await db.raw(`
    CREATE TABLE IF NOT EXISTS delivery_assignments (
      order_id CHAR(36) PRIMARY KEY,
      rider_id CHAR(36) NOT NULL,
      assigned_by CHAR(36) NOT NULL,
      assigned_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX delivery_rider (rider_id, order_id),
      FOREIGN KEY (order_id) REFERENCES orders(id),
      FOREIGN KEY (rider_id) REFERENCES users(id),
      FOREIGN KEY (assigned_by) REFERENCES users(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  await db.raw(`
    CREATE TABLE IF NOT EXISTS order_events (
      sequence BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
      order_id CHAR(36) NOT NULL,
      actor_id CHAR(36) NOT NULL,
      action VARCHAR(32) NOT NULL,
      status ENUM('placed','packing','ready','picked_up','out_for_delivery','delivered','cancelled','delivery_failed','returned') NOT NULL,
      action_key VARCHAR(100) CHARACTER SET ascii COLLATE ascii_bin NULL,
      request_hash CHAR(64) NULL,
      related_user_id CHAR(36) NULL,
      restocked BOOLEAN NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      UNIQUE (order_id, actor_id, action_key),
      INDEX order_history (order_id, sequence),
      FOREIGN KEY (order_id) REFERENCES orders(id),
      FOREIGN KEY (actor_id) REFERENCES users(id),
      FOREIGN KEY (related_user_id) REFERENCES users(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
};

exports.down = async (db) => {
  for (const table of ['order_events', 'delivery_assignments', 'order_items', 'orders']) {
    await db.schema.dropTableIfExists(table);
  }
};
