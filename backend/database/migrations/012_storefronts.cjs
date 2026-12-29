exports.up = async db => {
  await db.raw(`CREATE TABLE IF NOT EXISTS storefront_versions (
    id CHAR(36) PRIMARY KEY,
    location_id CHAR(36) NOT NULL,
    submitted_by CHAR(36) NOT NULL,
    settings JSON NOT NULL,
    logo CHAR(36),
    banner CHAR(36),
    status ENUM('pending','approved','rejected','superseded') NOT NULL DEFAULT 'pending',
    submitted_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    reviewed_by CHAR(36),
    reviewed_at DATETIME(3),
    reason VARCHAR(500),
    INDEX store_history(location_id,status,submitted_at),
    FOREIGN KEY(location_id) REFERENCES locations(id) ON DELETE CASCADE,
    FOREIGN KEY(submitted_by) REFERENCES users(id),
    FOREIGN KEY(reviewed_by) REFERENCES users(id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
};

exports.down = db => db.schema.dropTableIfExists('storefront_versions');
