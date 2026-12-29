// MySQL DDL commits implicitly. An interrupted upgrade can safely be rerun.
exports.up = async db => {
  await db.raw(`CREATE TABLE IF NOT EXISTS order_destinations (
    order_id CHAR(36) PRIMARY KEY,
    latitude DECIMAL(9,6) NOT NULL,
    longitude DECIMAL(9,6) NOT NULL,
    CHECK (latitude BETWEEN -90 AND 90 AND longitude BETWEEN -180 AND 180),
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  await db.raw(`CREATE TABLE IF NOT EXISTS offers (
    id CHAR(36) PRIMARY KEY,
    location_id CHAR(36) NOT NULL,
    product_id CHAR(36) NOT NULL,
    submitted_by CHAR(36) NOT NULL,
    previous_id CHAR(36) UNIQUE,
    title VARCHAR(100) NOT NULL,
    kind ENUM('percent','fixed','bogo','delivery') NOT NULL,
    amount INT UNSIGNED NOT NULL,
    original_minor INT UNSIGNED NOT NULL,
    low_minor INT UNSIGNED NOT NULL,
    minimum_minor INT UNSIGNED NOT NULL,
    quantity_limit INT UNSIGNED NOT NULL,
    customer_limit INT UNSIGNED NOT NULL,
    code VARCHAR(32),
    starts_at DATETIME(3) NOT NULL,
    ends_at DATETIME(3) NOT NULL,
    status ENUM('draft','pending','approved','rejected','changes','suspended','replaced') NOT NULL,
    reason VARCHAR(500),
    featured BOOLEAN NOT NULL DEFAULT FALSE,
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    CHECK (ends_at > starts_at AND quantity_limit >= customer_limit AND customer_limit > 0),
    INDEX review_queue (status,created_at),
    INDEX offer_window (location_id,product_id,status,ends_at),
    FOREIGN KEY (location_id,product_id) REFERENCES location_products(location_id,product_id),
    FOREIGN KEY (submitted_by) REFERENCES users(id),
    FOREIGN KEY (previous_id) REFERENCES offers(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  await db.raw(`CREATE TABLE IF NOT EXISTS offer_redemptions (
    order_id CHAR(36) NOT NULL,
    offer_id CHAR(36) NOT NULL,
    quantity SMALLINT UNSIGNED NOT NULL,
    discount_minor INT UNSIGNED NOT NULL,
    PRIMARY KEY (order_id,offer_id),
    INDEX campaign_usage (offer_id,order_id),
    FOREIGN KEY (offer_id) REFERENCES offers(id),
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);

  // Capture pre-existing prices for listings without creation events (including seeded stock).
  await db.raw(`CREATE TABLE IF NOT EXISTS offer_price_baselines (
    location_id CHAR(36) NOT NULL,
    product_id CHAR(36) NOT NULL,
    price_minor INT UNSIGNED NOT NULL,
    captured_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (location_id, product_id),
    FOREIGN KEY (location_id,product_id) REFERENCES location_products(location_id,product_id) ON DELETE CASCADE
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
  await db.raw(`INSERT IGNORE INTO offer_price_baselines (location_id,product_id,price_minor)
    SELECT location_id,product_id,price_minor FROM location_products`);
};

exports.down = async db => {
  for (const table of ['offer_price_baselines','offer_redemptions','offers','order_destinations']) {
    await db.schema.dropTableIfExists(table);
  }
};
