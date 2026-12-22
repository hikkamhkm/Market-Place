exports.up = async (db) => {
  await db.schema.createTable('admin_permissions', t => {
    t.specificType('user_id','CHAR(36)').primary().references('users.id').onDelete('CASCADE');
    t.string('scope', 20).notNullable();
  });
  await db.schema.createTable('notifications', t => {
    t.bigIncrements('id');
    t.specificType('user_id','CHAR(36)').notNullable().references('users.id').onDelete('CASCADE');
    t.string('message', 700).notNullable();
    t.timestamp('created_at').defaultTo(db.fn.now());
    t.index(['user_id','id']);
  });
  await db.schema.createTable('delivery_settlements', t => {
    t.specificType('order_id','CHAR(36)').primary().references('orders.id').onDelete('CASCADE');
    t.bigInteger('credit_minor').unsigned().notNullable();
    t.bigInteger('collected_minor').unsigned().notNullable();
    t.string('resolution', 32).notNullable();
    t.string('replacement_id',36);
    t.boolean('restocked').nullable();
  });
  await db.schema.alterTable('admin_audit_events', t => {
    t.string('request_id',36);
    t.string('actor_scope',20);
    t.string('result',16).notNullable().defaultTo('success');
    t.index(['action','created_at']);
  });
};
exports.down = async db => {
  await db.schema.alterTable('admin_audit_events', t => {
    t.dropIndex(['action','created_at']);
    t.dropColumns('request_id','actor_scope','result');
  });
  for (const name of ['delivery_settlements','notifications','admin_permissions']) await db.schema.dropTable(name);
};
