exports.up = async (db) => {
  await db.raw(`
    CREATE TABLE IF NOT EXISTS locations (
      id CHAR(36) PRIMARY KEY,
      kind ENUM('warehouse','shop') NOT NULL,
      name VARCHAR(120) NOT NULL,
      pickup_address VARCHAR(300) NOT NULL,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      INDEX locations_public (kind, active, name, id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  await db.raw(`
    CREATE TABLE IF NOT EXISTS location_memberships (
      location_id CHAR(36) NOT NULL,
      user_id CHAR(36) NOT NULL,
      PRIMARY KEY (location_id, user_id),
      INDEX memberships_user (user_id, location_id),
      FOREIGN KEY (location_id) REFERENCES locations(id),
      FOREIGN KEY (user_id) REFERENCES users(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  await db.raw(`
    CREATE TABLE IF NOT EXISTS products (
      id CHAR(36) PRIMARY KEY,
      name VARCHAR(160) NOT NULL,
      unit VARCHAR(40) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  await db.raw(`
    CREATE TABLE IF NOT EXISTS location_products (
      location_id CHAR(36) NOT NULL,
      product_id CHAR(36) NOT NULL,
      price_minor INT UNSIGNED NOT NULL,
      on_hand INT UNSIGNED NOT NULL,
      reserved INT UNSIGNED NOT NULL DEFAULT 0,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      PRIMARY KEY (location_id, product_id),
      FOREIGN KEY (location_id) REFERENCES locations(id),
      FOREIGN KEY (product_id) REFERENCES products(id),
      CHECK (reserved <= on_hand),
      CHECK (on_hand <= 1000000 AND price_minor BETWEEN 1 AND 10000000)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  await db.raw(`
    CREATE TABLE IF NOT EXISTS inventory_events (
      id CHAR(36) PRIMARY KEY,
      location_id CHAR(36) NOT NULL,
      product_id CHAR(36) NOT NULL,
      actor_id CHAR(36) NOT NULL,
      event_type ENUM('created','updated') NOT NULL,
      stock_delta INT NOT NULL,
      price_minor INT UNSIGNED NOT NULL,
      active BOOLEAN NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      FOREIGN KEY (location_id, product_id) REFERENCES location_products(location_id, product_id),
      FOREIGN KEY (actor_id) REFERENCES users(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  await db.raw(`
    CREATE TABLE IF NOT EXISTS delivery_areas (
      id CHAR(36) PRIMARY KEY,
      name VARCHAR(120) NOT NULL UNIQUE,
      fee_minor INT UNSIGNED NOT NULL,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      CHECK (fee_minor <= 10000000)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
};

exports.down = async (db) => {
  for (const table of ['delivery_areas', 'inventory_events', 'location_products', 'products', 'location_memberships', 'locations']) {
    await db.schema.dropTableIfExists(table);
  }
};
