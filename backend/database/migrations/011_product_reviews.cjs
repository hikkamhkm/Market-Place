exports.up = async db => {
  if (!await db.schema.hasColumn('location_products', 'review_blocked')) await db.schema.alterTable('location_products', t => {
    // Legacy inventory stays available. New listings are blocked until review.
    t.boolean('review_blocked').notNullable().defaultTo(false);
  });
  if (!await db.schema.hasTable('product_reviews')) await db.schema.createTable('product_reviews', t => {
    t.specificType('id', 'CHAR(36)').primary();
    t.specificType('location_id', 'CHAR(36)').notNullable();
    t.specificType('product_id', 'CHAR(36)').notNullable();
    t.foreign(['location_id','product_id']).references(['location_id','product_id'])
      .inTable('location_products').onDelete('CASCADE');
    t.specificType('submitted_by', 'CHAR(36)').notNullable().references('users.id');
    t.specificType('reviewed_by', 'CHAR(36)').nullable().references('users.id');
    t.string('name', 160).notNullable();
    t.string('unit', 40).notNullable();
    t.string('description', 1000).notNullable();
    t.string('aliases', 500).notNullable();
    t.specificType('category_id', 'CHAR(36)').nullable().references('categories.id');
    t.integer('photo_count').unsigned().notNullable();
    t.string('status', 20).notNullable().defaultTo('pending');
    t.string('reason', 500).nullable();
    t.timestamp('submitted_at', {precision: 3}).notNullable().defaultTo(db.fn.now(3));
    t.timestamp('reviewed_at', {precision: 3}).nullable();
    t.index(['status','submitted_at','id']);
    t.index(['location_id','product_id','status']);
    t.check('photo_count BETWEEN 1 AND 2');
  });
};

exports.down = async db => {
  await db.schema.dropTable('product_reviews');
  await db.schema.alterTable('location_products', t => t.dropColumn('review_blocked'));
};
