exports.up = async (db) => {
  await db.raw(`
    CREATE TABLE IF NOT EXISTS categories (
      id CHAR(36) PRIMARY KEY,
      parent_id CHAR(36) NULL,
      name VARCHAR(120) NOT NULL,
      slug VARCHAR(140) NOT NULL UNIQUE,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      INDEX categories_parent (parent_id),
      FOREIGN KEY (parent_id) REFERENCES categories(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  await db.raw(`ALTER TABLE products ADD COLUMN category_id CHAR(36) NULL, ADD INDEX products_category (category_id), ADD CONSTRAINT products_category_fk FOREIGN KEY (category_id) REFERENCES categories(id)`);
  await db.raw(`
    CREATE TABLE IF NOT EXISTS product_variants (
      id CHAR(36) PRIMARY KEY,
      location_id CHAR(36) NOT NULL,
      product_id CHAR(36) NOT NULL,
      sku_code VARCHAR(80) NOT NULL,
      name VARCHAR(160) NOT NULL,
      price_minor INT UNSIGNED NOT NULL,
      on_hand INT UNSIGNED NOT NULL DEFAULT 0,
      reserved INT UNSIGNED NOT NULL DEFAULT 0,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      UNIQUE (location_id, sku_code),
      UNIQUE (id, location_id, product_id),
      FOREIGN KEY (location_id, product_id) REFERENCES location_products(location_id, product_id),
      CHECK (reserved <= on_hand),
      CHECK (price_minor BETWEEN 1 AND 10000000)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
  await db.raw(`
    CREATE TABLE IF NOT EXISTS product_media (
      id CHAR(36) PRIMARY KEY,
      location_id CHAR(36) NOT NULL,
      product_id CHAR(36) NOT NULL,
      variant_id CHAR(36) NULL,
      url VARCHAR(1000) NOT NULL,
      thumbnail_url VARCHAR(1000) NULL,
      sort_order INT UNSIGNED NOT NULL DEFAULT 0,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX product_media_product (location_id, product_id, sort_order),
      FOREIGN KEY (location_id, product_id) REFERENCES location_products(location_id, product_id),
      FOREIGN KEY (variant_id, location_id, product_id) REFERENCES product_variants(id, location_id, product_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
};

exports.down = async (db) => {
  await db.schema.dropTableIfExists('product_media');
  await db.schema.dropTableIfExists('product_variants');
  await db.raw('ALTER TABLE products DROP FOREIGN KEY products_category_fk, DROP INDEX products_category, DROP COLUMN category_id');
  await db.schema.dropTableIfExists('categories');
};
