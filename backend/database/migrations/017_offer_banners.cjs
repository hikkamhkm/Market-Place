exports.up = db => db.raw(`CREATE TABLE IF NOT EXISTS offer_banners (
  offer_id CHAR(36) PRIMARY KEY, image MEDIUMBLOB NOT NULL,
  CHECK(OCTET_LENGTH(image) BETWEEN 1 AND 200000),
  FOREIGN KEY(offer_id) REFERENCES offers(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`);
exports.down = db => db.schema.dropTableIfExists('offer_banners');
