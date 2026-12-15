import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportData, importData } from '../src/backup';
import { ItemInput, listDeleted, migrate, purgeDeleted, recordSale, removeItem, restoreItem, saveItem, searchItems } from '../src/db';
import { report } from '../src/reports';
import {
  applyMassPrice, cashParts, expectedCash, lastBought, previewMassPrice, purchaseSummary, restock, stockWorth, suggestRaise, undoMassPrice, voidPurchase,
} from '../src/stocking';
import { addExpense } from '../src/reports';
import { open } from './helpers';

const NOW = new Date(2026, 11, 14, 10).getTime();
const item = (o: Partial<ItemInput> = {}): ItemInput => ({ name: 'Sardines', barcode: '111', unit: 'pc', price: 2500, cost: 2000, stock: 10000,
  low_at: 5000, pack_size: null, pack_price: null, pack_barcode: null, photo: 'p.jpg', thumb: 'p-s.jpg', expiry: null, fav: 0, ...o });
async function setup() {
  const db = open();
  await migrate(db);
  const id = await saveItem(db, item());
  return { db, id };
}
const get = (db: any, id: number) => db.getFirstAsync('SELECT * FROM items WHERE id = ?', [id]) as Promise<any>;

test('suggestRaise keeps the markup, rounds up to a peso, and only when cost rises', () => {
  assert.equal(suggestRaise(2500, 2000, 2200), 2800); // 25 * 1.1 = 27.5 -> 28
  assert.equal(suggestRaise(2500, 2000, 2000), null);
  assert.equal(suggestRaise(2500, 2000, 1800), null);
  assert.equal(suggestRaise(2500, 0, 1800), null);
});

test('restock adds stock, updates cost, logs purchase, and asks before raising the price', async () => {
  const { db, id } = await setup();
  const [r] = await restock(db, [{ itemId: id, qty: 24000, costEach: 2200 }], false, NOW);
  assert.deepEqual(r.costUp, { oldCost: 2000, newCost: 2200, price: 2500, suggested: 2800 });
  const it = await get(db, id);
  assert.deepEqual([it.stock, it.cost, it.price], [34000, 2200, 2500]);
  assert.equal((await purchaseSummary(db, NOW - 1000, NOW + 1000)).spent, 52800);
  assert.equal((await db.getAllAsync<any>('SELECT * FROM price_history', [])).length, 1);
  assert.equal((await lastBought(db)).get(id), 24000);
});

test('restock with total paid works out the cost of one; auto raise changes the price', async () => {
  const { db, id } = await setup();
  const [r] = await restock(db, [{ itemId: id, qty: 12000, total: 27600 }], true, NOW);
  assert.equal(r.raisedTo, 2900); // cost 23.00, 25*23/20 = 28.75 -> 29
  const it = await get(db, id);
  assert.deepEqual([it.cost, it.price], [2300, 2900]);
  // lower cost: no prompt, price stays
  const [r2] = await restock(db, [{ itemId: id, qty: 1000, costEach: 1500 }], true, NOW);
  assert.equal(r2.raisedTo, null); assert.equal(r2.costUp, null);
  assert.equal((await get(db, id)).price, 2900);
});

test('restock without a cost keeps the old cost; bad input is rejected whole', async () => {
  const { db, id } = await setup();
  await restock(db, [{ itemId: id, qty: 5000 }], false, NOW);
  assert.deepEqual([(await get(db, id)).stock, (await get(db, id)).cost], [15000, 2000]);
  await assert.rejects(restock(db, [{ itemId: id, qty: 1000 }, { itemId: id, qty: 0 }]), /more than zero/);
  assert.equal((await get(db, id)).stock, 15000);
});

test('cancelling a purchase takes the stock back once', async () => {
  const { db, id } = await setup();
  await restock(db, [{ itemId: id, qty: 5000, costEach: 2000 }], false, NOW);
  const p = await db.getFirstAsync<any>('SELECT id FROM purchases', []);
  await voidPurchase(db, p.id); await voidPurchase(db, p.id);
  assert.equal((await get(db, id)).stock, 10000);
  assert.equal((await purchaseSummary(db, 0, NOW + 1e9)).spent, 0);
});

test('report shows spent on stock; stock worth uses cost', async () => {
  const { db, id } = await setup();
  await restock(db, [{ itemId: id, qty: 5000, costEach: 2000 }], false, NOW);
  assert.equal((await report(db, NOW - 1000, NOW + 1000)).spent, 10000);
  assert.equal(await stockWorth(db), 30000); // 15 pcs * 20.00
});

test('deleted items come back with photo and barcode; old ones are purged after 30 days', async () => {
  const { db, id } = await setup();
  await removeItem(db, id, NOW);
  assert.equal((await searchItems(db, '')).length, 0);
  assert.equal((await listDeleted(db)).length, 1);
  await saveItem(db, item({ name: 'New one', barcode: '111' })); // the barcode is free again
  await restoreItem(db, id);
  const it = await get(db, id);
  assert.deepEqual([it.archived, it.photo, it.barcode], [0, 'p.jpg', null]); // taken by the new item
  await removeItem(db, id, NOW);
  assert.deepEqual(await purgeDeleted(db, NOW + 29 * 86400000), []);
  assert.deepEqual(await purgeDeleted(db, NOW + 31 * 86400000), ['p.jpg', 'p-s.jpg']);
  assert.equal((await listDeleted(db)).length, 0);
});

test('mass price: preview, apply, undo (items changed since are left alone)', async () => {
  const { db, id } = await setup();
  const id2 = await saveItem(db, item({ name: 'Noodles', barcode: '222', price: 1500, cost: 1200 }));
  const items = await searchItems(db, '');
  assert.deepEqual(previewMassPrice(items, 'add', 100).map((p) => [p.name, p.next]), [['Noodles', 1600], ['Sardines', 2600]]);
  assert.deepEqual(previewMassPrice(items, 'pct', 1000).map((p) => p.next), [1650, 2750]);
  assert.equal(previewMassPrice(items, 'set', 1500).length, 1);
  await applyMassPrice(db, previewMassPrice(items, 'add', 100), 'test', NOW);
  assert.deepEqual([(await get(db, id)).price, (await get(db, id2)).price], [2600, 1600]);
  await db.runAsync('UPDATE items SET price = 3000 WHERE id = ?', [id]);
  assert.deepEqual(await undoMassPrice(db, NOW), { restored: 1, skipped: 1 });
  assert.deepEqual([(await get(db, id)).price, (await get(db, id2)).price], [3000, 1500]);
  assert.deepEqual(await undoMassPrice(db), { restored: 0, skipped: 0 });
});

test('cash count: sales, utang, expenses and e-load cash', async () => {
  const { db, id } = await setup();
  const it = (await searchItems(db, ''))[0];
  await recordSale(db, [{ item: it, pack: false, qty: 2000, amount: null }], 5000, NOW);
  await addExpense(db, 1000, 'Ice', NOW);
  await db.runAsync("INSERT INTO load_tx (created_at,kind,provider,amount,fee,wallet_delta) VALUES (?,?,?,?,?,?)", [NOW, 'load', 'globe', 10000, 200, -10000]);
  await db.runAsync("INSERT INTO load_tx (created_at,kind,provider,amount,fee,wallet_delta) VALUES (?,?,?,?,?,?)", [NOW, 'cashout', 'gcash', 50000, 1000, 51000]);
  const p = await cashParts(db, NOW);
  assert.deepEqual(p, { cashSales: 5000, payments: 0, loadCash: 10200 - 50000, expenses: 1000 });
  assert.equal(expectedCash(100000, p), 100000 + 5000 + 10200 - 50000 - 1000);
  void id;
});

test('a backup with the new tables restores, and an old backup without them still works', async () => {
  const { db, id } = await setup();
  await restock(db, [{ itemId: id, qty: 1000, costEach: 2000 }], false, NOW);
  const data = await exportData(db, NOW);
  assert.ok(data.tables.purchases.length === 1);
  await importData(db, data);
  assert.equal((await purchaseSummary(db, 0, NOW + 1e9)).spent, 2000);
  delete (data.tables as any).purchases;
  await importData(db, data);
  assert.equal((await purchaseSummary(db, 0, NOW + 1e9)).spent, 0);
});
