const demoId = (number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;

exports.seed = async (db) => {
  const { hashPassword } = await import('../../api/dist/identity/password.js');
  const passwordHash = await hashPassword(process.env.DEMO_PASSWORD);
  const users = [
    ['customer', 'Demo Customer'], ['rider', 'Demo Rider'], ['admin', 'Demo Admin'],
    ['shop', 'Lagoon Shop Manager'], ['shop', 'Kallady Shop Manager'],
  ].map(([role, name], index) => ({
    id: demoId(100 + index), email: `${['customer', 'rider', 'admin', 'lagoon', 'kallady'][index]}@grocery.example`,
    name, role, password_hash: passwordHash,
  }));

  const locations = [
    { id: demoId(200), kind: 'warehouse', name: 'Eastern Fresh Depot', pickup_address: 'Warehouse, Batticaloa' },
    { id: demoId(201), kind: 'shop', name: 'Lagoon Grocers', pickup_address: 'Lagoon Road, Batticaloa' },
    { id: demoId(202), kind: 'shop', name: 'Kallady Family Store', pickup_address: 'Main Road, Kallady' },
  ];
  const examples = [
    ['Samba rice', '1 kg', 24500], ['Red lentils', '500 g', 26500], ['Coconut milk', '400 ml', 35000],
    ['Fresh tomatoes', '500 g', 21000], ['Ceylon tea', '100 g', 38000], ['Brown sugar', '1 kg', 31000],
    ['Farm eggs', '6 pack', 42000], ['Bread flour', '1 kg', 29000], ['Green chillies', '100 g', 11000],
  ];
  const products = examples.map(([name, unit], index) => ({ id: demoId(300 + index), name, unit }));
  const inventory = locations.flatMap(({ id }, locationIndex) => products
    .filter((_, index) => !locationIndex || index % 3 !== locationIndex)
    .map((product) => {
      const index = products.indexOf(product);
      return { location_id: id, product_id: product.id, price_minor: examples[index][2] + locationIndex * 1000, on_hand: 10 + index };
    }));
  const memberships = [
    { location_id: demoId(201), user_id: demoId(103) }, { location_id: demoId(202), user_id: demoId(104) },
  ];
  const areas = [
    { id: demoId(400), name: 'Batticaloa', fee_minor: 15000 },
    { id: demoId(401), name: 'Kallady', fee_minor: 18000 },
  ];

  await db.transaction(async (tx) => {
    for (const user of users) {
      const existing = await tx('users').where({ email: user.email }).first();
      if (existing && existing.id !== user.id) throw new Error('A demo email is already assigned to another account.');
      if (!existing) await tx('users').insert(user);
    }
    for (const [table, rows] of [
      ['locations', locations], ['location_memberships', memberships], ['products', products],
      ['location_products', inventory], ['delivery_areas', areas],
    ]) {
      await tx(table).insert(rows).onConflict().ignore();
    }
  });
};
