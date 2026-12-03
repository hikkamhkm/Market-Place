exports.up = async (db) => {
  await db.raw(`
    CREATE TABLE IF NOT EXISTS shop_applications (
      user_id CHAR(36) PRIMARY KEY,
      shop_name VARCHAR(120) NOT NULL,
      pickup_address VARCHAR(300) NOT NULL,
      status ENUM('pending','approved','rejected') NOT NULL DEFAULT 'pending',
      submitted_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      reviewed_by CHAR(36),
      reviewed_at DATETIME(3),
      INDEX application_queue (status, submitted_at, user_id),
      FOREIGN KEY (user_id) REFERENCES users(id),
      FOREIGN KEY (reviewed_by) REFERENCES users(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
  `);
};

exports.down = (db) => db.schema.dropTableIfExists('shop_applications');
