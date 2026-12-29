const flags = [
  ['offers','announced_at'], ['delivery_tracking','late_alert_at'],
  ['delivery_tracking','offline_alert_at'], ['dispatch_messages','escalated_at'],
];
exports.up = async db => {
  for (const [table,field] of flags) {
    if (!await db.schema.hasColumn(table,field)) {
      await db.schema.alterTable(table,t=>t.dateTime(field,{precision:3}).nullable());
    }
  }
};
exports.down = async db => {
  for (const [table,field] of flags) {
    if (await db.schema.hasColumn(table,field)) await db.schema.alterTable(table,t=>t.dropColumn(field));
  }
};
