exports.up = async db => {
  await db.raw(`CREATE TABLE IF NOT EXISTS delivery_tracking (
    order_id CHAR(36) PRIMARY KEY,
    pickup_code CHAR(6), delivery_code CHAR(6), attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
    last_attempt DATETIME(3), started_at DATETIME(3), deadline DATETIME(3),
    latitude DOUBLE, longitude DOUBLE, observed_at DATETIME(3), nearby_at DATETIME(3),
    gps_error BOOLEAN NOT NULL DEFAULT FALSE,
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
  )`);
  await db.raw(`CREATE TABLE IF NOT EXISTS dispatch_messages (
    id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY, order_id CHAR(36) NOT NULL,
    actor_id CHAR(36) NOT NULL, rider_id CHAR(36) NOT NULL,
    message VARCHAR(500) NOT NULL, reason VARCHAR(64), minutes TINYINT UNSIGNED,
    state ENUM('pending','approved','rejected','closed'), decided_by CHAR(36), decided_at DATETIME(3),
    created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    INDEX dispatch_queue (order_id, state, id),
    FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE,
    FOREIGN KEY (actor_id) REFERENCES users(id), FOREIGN KEY (rider_id) REFERENCES users(id),
    FOREIGN KEY (decided_by) REFERENCES users(id)
  )`);
  await db.raw(`INSERT IGNORE INTO delivery_tracking(order_id,started_at,deadline)
    SELECT id,updated_at,DATE_ADD(updated_at, INTERVAL 15 MINUTE) FROM orders
    WHERE status IN ('picked_up','out_for_delivery')`);
};

exports.down = async db => {
  await db.schema.dropTableIfExists('dispatch_messages');
  await db.schema.dropTableIfExists('delivery_tracking');
};
