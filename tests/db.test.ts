import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Db, findByBarcode, migrate, recordSale, removeItem, salesBetween, saveItem, searchItems, voidSale, ItemInput } from '../src/db';
import { parseMoney, peso } from '../src/format';

function open(): Db {
  const s = new DatabaseSync(':memory:');
  const db: Db = {
    execAsync: async (q) => { s.exec(q); },
    runAsync: async (q, p) => { const r = s.prepare(q).run(...p); return { lastInsertRowId: Number(r.lastInsertRowid), changes: Number(r.changes) }; },
    getAllAsync: async (q, p) => s.prepare(q).all(...p) as never,
    getFirstAsync: async (q, p) => (s.prepare(q).get(...p) ?? null) as never,
    withExclusiveTransactionAsync: async (task) => {
      s.exec('BEGIN');
      try { await task(db); s.exec('COMMIT'); } catch (e) { s.exec('ROLLBACK'); throw e; }
    },
  };
  return db;
}
const base: ItemInput = { name: 'Coffee', barcode: '0123456789012', unit: 'pc', price: 1200, cost: 900, stock: 30000, low_at: 5000,
  pack_size: 10, pack_price: 11000, pack_barcode: '4800000000001', photo: null, thumb: null };

test('items, barcodes, selling, voiding', async () => {
  const db = open();
  await migrate(db); await migrate(db);
  const coffee = await saveItem(db, base);
  const rice = await saveItem(db, { ...base, name: 'Rice 100%', barcode: null, pack_barcode: null, pack_size: null, pack_price: null, unit: 'kg', price: 5500, stock: 18000 });
  assert.equal((await findByBarcode(db, '123456789012'))!.pack, false);
  assert.equal((await findByBarcode(db, '4800000000001'))!.pack, true);
  await assert.rejects(saveItem(db, { ...base, name: 'Other', barcode: '4800000000001', pack_barcode: null }), /already used/);
  await saveItem(db, base, coffee); // editing itself is allowed
  assert.equal((await searchItems(db, '100%')).length, 1);
  assert.equal((await searchItems(db, '_')).length, 0);

  const items = await searchItems(db, '');
  const c = items.find((i) => i.id === coffee)!, r = items.find((i) => i.id === rice)!;
  const cart = [
    { item: c, pack: false, qty: 3000, amount: null },
    { item: c, pack: true, qty: 1000, amount: null },
    { item: r, pack: false, qty: 364, amount: 2000 },
  ];
  await assert.rejects(recordSale(db, cart, 100), /less than/);
  const id = await recordSale(db, cart, 20000, 1000);
  const stock = async () => (await searchItems(db, '')).map((i) => i.stock);
  assert.deepEqual(await stock(), [17000, 17636]);
  const [sale] = await salesBetween(db, 0, 2000);
  assert.equal(sale.total, 3600 + 11000 + 2000);
  assert.equal(sale.lines.length, 3);
  assert.equal((await salesBetween(db, 2000, 3000)).length, 0);
  await voidSale(db, id); await voidSale(db, id);
  assert.deepEqual(await stock(), [30000, 18000]);

  await removeItem(db, coffee);
  assert.equal(await findByBarcode(db, '123456789012'), null);
  await saveItem(db, { ...base, name: 'New coffee' });
});

test('money', () => {
  assert.equal(parseMoney('₱1,000.50'), 100050);
  assert.equal(parseMoney('abc'), null);
  assert.equal(parseMoney('-5'), null);
  assert.equal(peso(123456), '₱1,234.56');
});
