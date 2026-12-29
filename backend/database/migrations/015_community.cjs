// Keep customer preferences separate from the public review projection.
exports.up = async db => {
  const id = (t, name = 'id') => t.specificType(name, 'CHAR(36)').notNullable();
  const ref = (t, name, table) => id(t, name).references(table + '.id').onDelete('CASCADE');
  const created = t => t.dateTime('created_at', { precision: 3 }).notNullable().defaultTo(db.fn.now(3));
  await db.schema.createTable('customer_preferences', t => {
    ref(t, 'customer_id', 'users').primary();
    t.boolean('marketing').notNullable().defaultTo(false);
  });
  await db.schema.createTable('favourite_shops', t => {
    ref(t, 'customer_id', 'users');
    ref(t, 'location_id', 'locations');
    t.primary(['customer_id', 'location_id']);
  });
  await db.schema.createTable('saved_addresses', t => {
    id(t).primary();
    ref(t, 'customer_id', 'users');
    ref(t, 'area_id', 'delivery_areas');
    t.string('label', 50).notNullable();
    t.string('address', 300).notNullable();
    t.string('phone', 25).notNullable();
    t.double('latitude');
    t.double('longitude');
    t.string('instructions', 300);
    t.boolean('is_default').notNullable();
    t.index(['customer_id', 'is_default']);
  });
  await db.schema.createTable('shop_reviews', t => {
    id(t).primary();
    ref(t, 'order_id', 'orders').unique();
    for (const field of ['quality', 'packaging', 'service', 'rider']) {
      t.tinyint(field).unsigned().notNullable();
      t.check(field + ' BETWEEN 1 AND 5');
    }
    t.string('comment', 800).notNullable();
    t.string('reply', 800);
    t.boolean('hidden').notNullable().defaultTo(false);
    created(t);
    t.index(['hidden', 'created_at']);
  });
  await db.schema.createTable('order_complaints', t => {
    id(t).primary();
    ref(t, 'order_id', 'orders');
    t.string('category', 50).notNullable();
    t.string('description', 1000).notNullable();
    t.specificType('evidence', 'MEDIUMBLOB');
    t.string('response', 800);
    t.string('status', 24).notNullable().defaultTo('open');
    t.string('resolution', 500);
    created(t);
    t.index(['status','created_at']);
  });
  await db.schema.createTable('stock_alert_settings', t => {
    ref(t, 'location_id', 'locations').primary();
    t.integer('low').unsigned().notNullable().defaultTo(10);
    t.integer('critical').unsigned().notNullable().defaultTo(5);
    t.string('last_alert',64);
    t.check('critical < low');
  });
  await db.schema.createTable('product_views', t => {
    ref(t, 'customer_id', 'users');
    id(t, 'location_id');
    id(t, 'product_id');
    t.date('viewed_on').notNullable();
    t.foreign(['location_id','product_id']).references(['location_id','product_id']).inTable('location_products').onDelete('CASCADE');
    t.primary(['location_id','viewed_on','product_id','customer_id']);
  });
};

exports.down = async db => {
  for (const name of ['product_views', 'stock_alert_settings', 'order_complaints', 'shop_reviews',
    'saved_addresses', 'favourite_shops', 'customer_preferences']) await db.schema.dropTableIfExists(name);
};
