import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportData, importData, parseBackup, photoNames, readBackupZip, writeBackupZip, bytesToText } from '../src/backup';
import { CartLine, Item, ItemInput, migrate, MIGRATIONS, recordSale, saveItem, searchItems, voidSale, SCHEMA_VERSION, priceHistory } from '../src/db';
import { addMonthsIso, csvCell, periodLabel, periodRange, shiftPeriod, validIsoDate } from '../src/format';
import { cashDue, findRef, getWallets, loadBetween, lowWallets, normalizeNumber, recordLoad, setWallet, suggestFee, voidLoad, walletDelta } from '../src/load';
import { checkPin, checkRecovery, makePin, validPin } from '../src/pin';
import { addExpense, cancelExpense, expensesBetween, expiring, lowStock, report, reportCsv } from '../src/reports';
import { addManualDebt, cancelPayment, getPerson, isOverdue, limitState, listPersons, personHistory, recordPayment, removePerson, savePerson, statementText, voidEntry } from '../src/utang';
import { open } from './helpers';

const NOV = (d: number, h = 9) => new Date(2026, 10, d, h).getTime();
const item = (o: Partial<ItemInput> = {}): ItemInput => ({ name: 'Coffee', barcode: null, unit: 'pc', price: 1200, cost: 900, stock: 30000,
  low_at: 5000, pack_size: null, pack_price: null, pack_barcode: null, photo: null, thumb: null, expiry: null, fav: 0, ...o });
const line = (i: Item, qty: number, o: Partial<CartLine> = {}): CartLine => ({ item: i, pack: false, qty, amount: null, ...o });
async function withItems() {
  const db = open();
  await migrate(db);
  await saveItem(db, item({ name: 'Sardines', price: 2500, cost: 2000, stock: 24000 }));
  await saveItem(db, item({ name: 'Rice', unit: 'kg', price: 5500, cost: 4500, stock: 18000 }));
  const [rice, sardines] = await searchItems(db, '');
  return { db, sardines, rice };
}

test('upgrading a stage 1 database keeps every record', async () => {
  const db = open();
  await db.execAsync('PRAGMA foreign_keys = ON;');
  await db.execAsync(MIGRATIONS[0]);
  await db.execAsync('PRAGMA user_version = 1');
  await db.runAsync("INSERT INTO items (name,unit,price,cost,stock,low_at,photo,thumb) VALUES ('Old item','pc',1000,800,5000,1000,'a.jpg','a-s.jpg')", []);
  await db.runAsync('INSERT INTO sales (created_at,total,cash) VALUES (?,?,?)', [NOV(1), 1000, 1000]);
  await db.runAsync("INSERT INTO sale_lines (sale_id,item_id,name,unit,pack,qty,price,cost,total,stock_used) VALUES (1,1,'Old item','pc',0,1000,1000,800,1000,1000)", []);
  await db.runAsync("INSERT INTO settings (key,value) VALUES ('app','{\"dark\":false}')", []);
  await migrate(db);
  await migrate(db);
  const it = await db.getFirstAsync<any>('SELECT * FROM items', []);
  assert.deepEqual([it.name, it.photo, it.stock, it.fav, it.expiry], ['Old item', 'a.jpg', 5000, 0, null]);
  const sale = await db.getFirstAsync<any>('SELECT * FROM sales', []);
  assert.deepEqual([sale.total, sale.kind, sale.person_id], [1000, 'cash', null]);
  assert.equal((await db.getFirstAsync<any>("SELECT value FROM settings WHERE key='app'", [])).value, '{"dark":false}');
  assert.equal((await db.getFirstAsync<any>('PRAGMA user_version', [])).user_version, SCHEMA_VERSION);
  assert.equal((await getWallets(db)).length, 4);
});

test('utang: oldest first, paid items stay as history, new items after payment', async () => {
  const db = open();
  await migrate(db);
  const rosa = await savePerson(db, { name: 'Aling Rosa', phone: null, limit_amount: null }, undefined, NOV(1));
  await assert.rejects(savePerson(db, { name: 'aling  rosa', phone: null, limit_amount: null }), /already in the list/);
  await addManualDebt(db, rosa, '2 sardines', 5000, NOV(1));
  await addManualDebt(db, rosa, '1 kg rice', 5500, NOV(3));
  assert.equal((await getPerson(db, rosa))!.balance, 10500);
  await assert.rejects(recordPayment(db, rosa, 0, null), /more than zero/);
  const pay = await recordPayment(db, rosa, 7000, 'cash', NOV(5));
  let { entries } = await personHistory(db, rosa);
  assert.deepEqual(entries.map((e) => [e.description, e.paid]).reverse(), [['2 sardines', 5000], ['1 kg rice', 2000]]);
  await addManualDebt(db, rosa, '3 coffee', 3600, NOV(8));
  assert.equal((await getPerson(db, rosa))!.balance, 7100);
  await assert.rejects(recordPayment(db, rosa, 7200, null), /more than the balance/);
  assert.equal((await getPerson(db, rosa))!.balance, 7100);
  await assert.rejects(voidEntry(db, entries.find((e) => e.paid === 2000)!.id), /already paid/);
  // paying the rest goes to rice first, then coffee
  const pay2 = await recordPayment(db, rosa, 4000, null, NOV(9));
  ({ entries } = await personHistory(db, rosa));
  assert.deepEqual(entries.map((e) => e.paid).reverse(), [5000, 5500, 500]);
  await cancelPayment(db, pay2); await cancelPayment(db, pay2);
  ({ entries } = await personHistory(db, rosa));
  assert.deepEqual(entries.map((e) => e.paid).reverse(), [5000, 2000, 0]);
  assert.equal((await getPerson(db, rosa))!.balance, 7100);
  await cancelPayment(db, pay);
  assert.equal((await getPerson(db, rosa))!.balance, 14100);
  await assert.rejects(removePerson(db, rosa), /still owes/);
  const now = await personHistory(db, rosa);
  const text = statementText((await getPerson(db, rosa))!, now.entries, now.payments, NOV(20));
  assert.match(text, /2 sardines {2}₱50.00\n/);
  assert.match(text, /Balance: ₱141.00/);
  // a manual item can be cancelled while unpaid
  const manual = entries.find((e) => e.description === '3 coffee')!;
  await voidEntry(db, manual.id);
  assert.equal((await getPerson(db, rosa))!.balance, 10500);
  await recordPayment(db, rosa, 10500, null);
  await removePerson(db, rosa);
  assert.equal((await listPersons(db)).length, 0);
});

test('utang limits and reminders', async () => {
  const p = { limit_amount: 30000, balance: 24000 } as any;
  assert.equal(limitState(p), 'near');
  assert.equal(limitState(p, 7000), 'over');
  assert.equal(limitState({ limit_amount: 30000, balance: 1000 }), 'ok');
  assert.equal(limitState({ limit_amount: null, balance: 9e9 }), 'none');
  const now = NOV(30);
  assert.equal(isOverdue({ balance: 100, oldest_unpaid: NOV(1) } as any, 30, now), false);
  assert.equal(isOverdue({ balance: 100, oldest_unpaid: NOV(1) } as any, 29, now), true);
  assert.equal(isOverdue({ balance: 0, oldest_unpaid: null } as any, 1, now), false);
});

test('selling on utang is all-or-nothing and can be cancelled', async () => {
  const { db, sardines, rice } = await withItems();
  const tonyo = await savePerson(db, { name: 'Mang Tonyo', phone: null, limit_amount: 20000 });
  const cart = [line(sardines, 2000), line(rice, 364, { amount: 2000 })];
  const sale = await recordSale(db, cart, 0, NOV(2), tonyo);
  assert.equal((await getPerson(db, tonyo))!.balance, 5000 + 2000);
  assert.deepEqual((await searchItems(db, '')).map((i) => i.stock), [17636, 22000]);
  const s = await db.getFirstAsync<any>('SELECT * FROM sales WHERE id = ?', [sale]);
  assert.deepEqual([s.kind, s.cash, s.person_id, s.total], ['utang', 0, tonyo, 7000]);
  await recordPayment(db, tonyo, 100, null);
  await assert.rejects(voidSale(db, sale), /already paid/);
  assert.deepEqual((await searchItems(db, '')).map((i) => i.stock), [17636, 22000]);
  const [{ id: payId }] = (await personHistory(db, tonyo)).payments;
  await cancelPayment(db, payId);
  await voidSale(db, sale);
  assert.deepEqual((await searchItems(db, '')).map((i) => i.stock), [18000, 24000]);
  assert.equal((await getPerson(db, tonyo))!.balance, 0);
  // a failed utang sale leaves nothing behind
  await db.runAsync('UPDATE persons SET archived = 1 WHERE id = ?', [tonyo]);
  await assert.rejects(recordSale(db, [line(sardines, 1000)], 0, NOV(3), tonyo), /not in the utang list/);
  assert.equal((await db.getFirstAsync<any>('SELECT COUNT(*) AS n FROM sales', []))!.n, 1);
  assert.deepEqual((await searchItems(db, '')).map((i) => i.stock), [18000, 24000]);
});

test('load and GCash wallets, fees, references, utang', async () => {
  const db = open();
  await migrate(db);
  await setWallet(db, 'gcash', 500000, 50000);
  await setWallet(db, 'smart', 10000, 5000);
  assert.equal(normalizeNumber('+63 917-123-4567'), '09171234567');
  assert.equal(normalizeNumber('0917 123 456'), null);
  const base = { number: null, fee: 0, ref: null, receipt: null, note: null, personId: null, provider: 'gcash' as const };
  await assert.rejects(recordLoad(db, { ...base, kind: 'cashin', amount: 100000 }), /reference number or add the receipt/);
  await assert.rejects(recordLoad(db, { ...base, kind: 'load', provider: 'smart', amount: 5000 }), /mobile number/);
  await assert.rejects(recordLoad(db, { ...base, kind: 'cashin', provider: 'smart', amount: 5000, ref: 'x' }), /GCash only/);
  const cashin = await recordLoad(db, { ...base, kind: 'cashin', amount: 100000, fee: 1000, ref: 'REF-1' }, NOV(2));
  const cashout = await recordLoad(db, { ...base, kind: 'cashout', amount: 50000, fee: 1000, receipt: 'r.jpg' }, NOV(2, 10));
  const load = await recordLoad(db, { ...base, kind: 'load', provider: 'smart', amount: 5000, fee: 200, number: '0917 123 4567' }, NOV(2, 11));
  const wallets = async () => Object.fromEntries((await getWallets(db)).map((w) => [w.key, w.balance]));
  assert.deepEqual(await wallets(), { gcash: 500000 - 100000 + 51000, smart: 5000, globe: 0, dito: 0 });
  assert.deepEqual(lowWallets(await getWallets(db)).map((w) => w.key).sort(), ['dito', 'globe', 'smart']);
  assert.equal((await findRef(db, 'ref-1'))!.id, cashin);
  assert.equal(await findRef(db, 'nope'), null);
  assert.equal(cashDue('cashin', 100000, 1000), 101000);
  assert.equal(cashDue('cashout', 50000, 1000), -50000);
  assert.equal(walletDelta('cashout', 50000, 1000), 51000);
  await assert.rejects(recordLoad(db, { ...base, kind: 'cashout', amount: 1000, fee: 0, ref: 'z', personId: 1 }), /cannot be put on utang/);
  await voidLoad(db, cashin); await voidLoad(db, cashin);
  assert.equal((await wallets()).gcash, 500000 + 51000);
  assert.equal(await findRef(db, 'REF-1'), null);
  assert.equal((await loadBetween(db, NOV(2, 0), NOV(3, 0))).length, 3);
  // load on utang
  const p = await savePerson(db, { name: 'Jenny', phone: null, limit_amount: null });
  const l2 = await recordLoad(db, { ...base, kind: 'load', provider: 'globe', amount: 10000, fee: 300, number: '09981234567', personId: p }, NOV(4));
  assert.equal((await getPerson(db, p))!.balance, 10300);
  assert.equal((await getWallets(db)).find((w) => w.key === 'globe')!.balance, -10000);
  await recordPayment(db, p, 100, null);
  await assert.rejects(voidLoad(db, l2), /already paid/);
  assert.equal((await getWallets(db)).find((w) => w.key === 'globe')!.balance, -10000);
  const rules = { loadMarkup: 200, feeStep: 50000, feePerStep: 1000 };
  assert.deepEqual([suggestFee('load', 5000, rules), suggestFee('cashin', 50000, rules), suggestFee('cashin', 50100, rules), suggestFee('cashout', 0, rules)], [200, 1000, 2000, 0]);
  void load; void cashout;
});

test('reports, expenses, stock alerts', async () => {
  const { db, sardines, rice } = await withItems();
  await saveItem(db, item({ name: 'Milk', stock: 3000, low_at: 5000, expiry: '2026-12-05' }));
  await saveItem(db, item({ name: 'Old milk', stock: 0, expiry: '2026-01-01' }));
  await saveItem(db, item({ name: 'Canned', stock: 1000, low_at: 0, expiry: '2027-06-01' }));
  assert.deepEqual((await lowStock(db)).map((i) => i.name), ['Milk', 'Old milk']);
  assert.deepEqual((await expiring(db, 30, NOV(30))).map((i) => i.name), ['Milk']);
  await assert.rejects(saveItem(db, item({ name: 'Bad', expiry: '2026-02-31' })), /expiry date/);
  const jenny = await savePerson(db, { name: 'Jenny', phone: null, limit_amount: null });
  const s1 = await recordSale(db, [line(sardines, 2000), line(rice, 1500)], 20000, NOV(10));
  await recordSale(db, [line(sardines, 1000)], 0, NOV(10, 15), jenny);
  const voided = await recordSale(db, [line(sardines, 5000)], 20000, NOV(11));
  await voidSale(db, voided);
  await recordSale(db, [line(sardines, 1000)], 2500, new Date(2026, 11, 1, 9).getTime());
  await recordPayment(db, jenny, 1000, null, NOV(12));
  await addExpense(db, 3000, 'Ice', NOV(10));
  await addExpense(db, 500, 'Bag', NOV(10, 12));
  const gone = (await expensesBetween(db, NOV(10, 0), NOV(11, 0)))[0];
  await cancelExpense(db, gone.id);
  await assert.rejects(addExpense(db, 0, 'x'), /more than zero/);
  await recordLoad(db, { kind: 'cashin', provider: 'gcash', number: null, amount: 10000, fee: 1500, ref: 'A', receipt: null, note: null, personId: null }, NOV(10));
  const [from, to] = periodRange('month', NOV(15));
  const r = await report(db, from, to);
  assert.equal(r.sales, 5000 + 8250 + 2500);
  assert.equal(r.salesCount, 2);
  assert.equal(r.onUtang, 2500);
  assert.equal(r.profit, (5000 - 4000) + (8250 - 6750) + (2500 - 2000));
  assert.equal(r.payments, 1000);
  assert.equal(r.loadFees, 1500);
  assert.equal(r.expenses, 3000); // the 500 one was cancelled
  assert.equal(r.net, r.profit + 1500 - 3000);
  assert.deepEqual(r.items.map((i) => [i.name, i.qty, i.total]), [['Rice', 1500, 8250], ['Sardines', 3000, 7500]]);
  assert.equal(r.zeroCostSold, false);
  const [df, dt] = periodRange('day', NOV(10));
  assert.equal((await report(db, df, dt)).salesCount, 2);
  assert.equal((await report(db, ...periodRange('year', NOV(10)))).sales, r.sales + 2500);
  const csv = await reportCsv(db, 'month', NOV(15), from, to);
  assert.ok(csv.startsWith('﻿Report for November 2026\r\n'));
  assert.match(csv, /Net profit,/);
  assert.match(csv, /"Nov 10, 2026",9:00 AM,\d+,Cash,,Sardines,pc,2,25,50,/);
  assert.match(csv, /Utang,Jenny,Sardines/);
  assert.match(csv, /GCash cash in,GCash,,100,15,A/);
  assert.match(csv, /Cancelled/);
  void s1;
});

test('dates and spreadsheet cells', () => {
  assert.deepEqual(periodRange('month', NOV(15)), [new Date(2026, 10, 1).getTime(), new Date(2026, 11, 1).getTime()]);
  assert.deepEqual(periodRange('year', NOV(15)), [new Date(2026, 0, 1).getTime(), new Date(2027, 0, 1).getTime()]);
  assert.equal(shiftPeriod('month', new Date(2026, 0, 31).getTime(), 1), new Date(2026, 1, 1).getTime());
  assert.equal(shiftPeriod('month', NOV(5), -11), new Date(2025, 11, 1).getTime());
  assert.equal(periodLabel('month', NOV(15)), 'November 2026');
  assert.equal(periodLabel('day', NOV(15)), 'Nov 15, 2026');
  assert.equal(addMonthsIso(new Date(2026, 0, 31).getTime(), 1), '2026-02-28');
  assert.equal(addMonthsIso(new Date(2026, 10, 15).getTime(), 13), '2027-12-15');
  assert.equal(validIsoDate('2028-02-29'), true);
  assert.equal(validIsoDate('2026-02-29'), false);
  assert.equal(csvCell('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvCell('-5'), '-5');
  assert.equal(csvCell('Juan, "JR"'), '"Juan, ""JR"""');
});

test('PIN and recovery code', () => {
  assert.equal(validPin('123'), false);
  assert.equal(validPin('1234567'), false);
  assert.equal(validPin('12a4'), false);
  const { record, recoveryCode } = makePin('4821');
  assert.equal(checkPin(record, '4821'), true);
  assert.equal(checkPin(record, '4822'), false);
  assert.equal(checkRecovery(record, recoveryCode), true);
  assert.equal(checkRecovery(record, recoveryCode.slice(0, 4) + ' ' + recoveryCode.slice(4)), true);
  assert.equal(checkRecovery(record, '00000000'), recoveryCode === '00000000');
  assert.equal(recoveryCode.length, 8);
  assert.throws(() => makePin('1'), /4 to 6/);
});

test('backup: export, restore into a fresh phone, bad files change nothing, zip streams', async () => {
  const { db, sardines } = await withItems();
  const p = await savePerson(db, { name: 'Rosa', phone: '0917', limit_amount: 1000 });
  await recordSale(db, [line(sardines, 2000)], 0, NOV(2), p);
  await recordPayment(db, p, 2000, 'part', NOV(3));
  await recordLoad(db, { kind: 'cashin', provider: 'gcash', number: null, amount: 1000, fee: 10, ref: 'R1', receipt: 'rec.jpg', note: null, personId: null }, NOV(3));
  await db.runAsync("UPDATE items SET photo='p.jpg', thumb='p-s.jpg' WHERE name='Sardines'", []);
  await db.runAsync("INSERT INTO settings (key,value) VALUES ('app','{\"dark\":false}')", []);
  const data = await exportData(db, 123);
  assert.deepEqual(photoNames(data).sort(), ['p-s.jpg', 'p.jpg', 'rec.jpg']);

  const fresh = open();
  await migrate(fresh);
  await saveItem(fresh, item({ name: 'Junk' }));
  await recordSale(fresh, [line((await searchItems(fresh, ''))[0], 1000)], 5000);
  await importData(fresh, parseBackup(JSON.stringify(data)));
  assert.deepEqual(await exportData(fresh, 123), data);
  // new records still get fresh ids after a restore
  const newPerson = await savePerson(fresh, { name: 'Next', phone: null, limit_amount: null });
  assert.ok(newPerson > p);

  // a damaged backup changes nothing
  const before = await exportData(fresh, 1);
  const broken = JSON.parse(JSON.stringify(data));
  broken.tables.debt_entries[0].person_id = 9999; // points to nobody
  await assert.rejects(importData(fresh, broken), /nothing was changed/);
  broken.tables.items[0].name = { bad: true };
  await assert.rejects(importData(fresh, broken), /damaged/);
  assert.deepEqual(await exportData(fresh, 1), before);
  assert.throws(() => parseBackup('hello'), /not a Tindahan backup/);
  assert.throws(() => parseBackup('{"format":"x"}'), /not a Tindahan backup/);
  assert.throws(() => parseBackup(JSON.stringify({ ...data, schema: 99 })), /newer version/);
  // an older (stage 1) backup restores into the newer app
  const old = JSON.parse(JSON.stringify(data));
  old.schema = 1;
  for (const t of ['persons', 'debt_entries', 'payments', 'payment_allocations', 'load_tx', 'expenses', 'wallets']) delete old.tables[t];
  for (const r of old.tables.items) { delete r.expiry; delete r.fav; }
  for (const r of old.tables.sales) { delete r.kind; delete r.person_id; }
  old.tables.sale_lines = old.tables.sale_lines.slice(0, 0); old.tables.sales = [];
  await importData(fresh, parseBackup(JSON.stringify(old)));
  assert.equal((await searchItems(fresh, '')).length, 2);
  assert.equal((await getWallets(fresh)).length, 4);

  // zip: stream out and back in with awkward chunk sizes
  const photoA = new Uint8Array(70000).map((_, i) => (i * 7) % 251);
  const photoB = new Uint8Array([1, 2, 3]);
  const parts: Uint8Array[] = [];
  const json = JSON.stringify(data);
  await writeBackupZip(json, [
    { name: 'p.jpg', read: async () => photoA }, { name: 'gone.jpg', read: async () => { throw new Error('missing'); } },
    { name: 'rec.jpg', read: async () => photoB },
  ], (c) => parts.push(c.slice()));
  const zip = new Uint8Array(parts.reduce((n, c) => n + c.length, 0));
  let at = 0; for (const c of parts) { zip.set(c, at); at += c.length; }
  for (const size of [1, 7, 1000, zip.length]) {
    const got: Record<string, Uint8Array> = {};
    let pos = 0;
    await readBackupZip(async () => { if (pos >= zip.length) return null; const c = zip.slice(pos, pos + size); pos += size; return c; }, (n, b) => { got[n] = b; });
    assert.deepEqual(Object.keys(got).sort(), ['data.json', 'photos/p.jpg', 'photos/rec.jpg']);
    assert.equal(bytesToText(got['data.json']), json);
    assert.deepEqual(got['photos/p.jpg'], photoA);
  }
  let pos = 0;
  await assert.rejects(readBackupZip(async () => { if (pos) return null; pos = 1; return new TextEncoder().encode('this is not a zip file at all, just text'); }, () => {}), /not a Tindahan backup/);
});

test('price changes are logged, old sales keep their price, and a one-time price is saved on the sale', async () => {
  const db = open(); await migrate(db);
  const id = await saveItem(db, item({ name: 'Sardines', price: 2500, cost: 2000 }));
  const it1 = (await searchItems(db, 'Sar'))[0];
  const s1 = await recordSale(db, [{ item: it1, pack: false, qty: 1000, amount: null }], 2500);
  await saveItem(db, item({ name: 'Sardines', price: 2800, cost: 2300 }), id);
  await saveItem(db, item({ name: 'Sardines', price: 2800, cost: 2300 }), id); // no change, no log
  const it2 = (await searchItems(db, 'Sar'))[0];
  const s2 = await recordSale(db, [{ item: it2, pack: false, qty: 2000, amount: null }], 5600);
  const s3 = await recordSale(db, [{ item: it2, pack: false, qty: 1000, amount: null, price: 2500 }], 2500);
  const line = async (sid: number) => ({ ...(await db.getFirstAsync<any>('SELECT price,total FROM sale_lines WHERE sale_id = ?', [sid]))! });
  assert.deepEqual(await line(s1), { price: 2500, total: 2500 });
  assert.deepEqual(await line(s2), { price: 2800, total: 5600 });
  assert.deepEqual(await line(s3), { price: 2500, total: 2500 });
  assert.equal((await db.getFirstAsync<any>('SELECT price FROM items WHERE id = ?', [id]))!.price, 2800);
  const h = await priceHistory(db, id);
  assert.equal(h.length, 1);
  assert.deepEqual([h[0].old_price, h[0].new_price], [2500, 2800]);
});

import { suggestFee, amountForBudget } from '../src/load';
import { holdSale, confirmPendingSale, cancelPending, listPending, holdLoad, confirmPendingLoad } from '../src/pending';
import { salesSeries } from '../src/reports';

const R = { loadMarkup: 0, feeStep: 50000, feePerStep: 0, loadPct: 500, gcashPct: 200, minBelow: 10000, minMargin: 2500 };

test('margin: percent, minimum on small amounts, and the budget calculator', () => {
  assert.equal(suggestFee('load', 50000, R), 2500); // 5% of 500 = 25
  assert.equal(suggestFee('load', 1000, R), 2500); // ₱10 load: minimum margin 25
  assert.equal(suggestFee('load', 10000, R), 2500); // at the limit: 5% = 5, minimum applies
  assert.equal(suggestFee('load', 20000, R), 1000); // above the limit: 5% = 10
  assert.equal(suggestFee('cashin', 100000, R), 2000);
  assert.equal(suggestFee('load', 0, R), 0);
  const b = amountForBudget('load', 100000, R)!;
  assert.ok(b.amount + b.fee <= 100000 && b.amount + 100 + suggestFee('load', b.amount + 100, R) > 100000);
  assert.equal(b.fee, suggestFee('load', b.amount, R));
  assert.equal(amountForBudget('load', 50, R), null);
  assert.deepEqual(amountForBudget('load', 3500, R), { amount: 1000, fee: 2500, total: 3500 });
});

test('bulk price applies from the bulk quantity, and liters sell in parts', async () => {
  const { db } = await withItems();
  await saveItem(db, item({ name: 'Egg', price: 1000, cost: 800, stock: 90000, bulk_qty: 12000, bulk_price: 900 }));
  await saveItem(db, item({ name: 'Oil', unit: 'L', price: 12000, cost: 10000, stock: 5000 }));
  const [egg] = await searchItems(db, 'Egg'); const [oil] = await searchItems(db, 'Oil');
  assert.equal(oil.unit, 'L');
  const s1 = await recordSale(db, [line(egg, 11000)], 11000);
  const s2 = await recordSale(db, [line(egg, 12000)], 10800);
  const s3 = await recordSale(db, [line(oil, 250)], 3000);
  const t = async (id: number) => (await db.getFirstAsync<any>('SELECT price,total FROM sale_lines WHERE sale_id = ?', [id]))!;
  assert.equal((await t(s1)).total, 11000); assert.equal((await t(s2)).price, 900); assert.equal((await t(s2)).total, 10800);
  assert.equal((await t(s3)).total, 3000);
  await assert.rejects(saveItem(db, item({ name: 'Bad', bulk_qty: 5000, bulk_price: null })));
});

test('pending: hold stock, confirm at the saved price, cancel gives stock back', async () => {
  const { db, sardines } = await withItems();
  const stock = async () => (await db.getFirstAsync<any>('SELECT stock FROM items WHERE id = ?', [sardines.id]))!.stock;
  const id = await holdSale(db, [line(sardines, 3000)], 'Mang Tonyo', true);
  assert.equal(await stock(), 21000);
  await saveItem(db, item({ name: 'Sardines', price: 9900, cost: 2000, stock: 21000 }), sardines.id); // price changes meanwhile
  const sid = await confirmPendingSale(db, id, 7500);
  assert.equal(await stock(), 21000); // not taken off twice
  assert.equal((await db.getFirstAsync<any>('SELECT total FROM sales WHERE id = ?', [sid]))!.total, 7500);
  await assert.rejects(confirmPendingSale(db, id, 7500)); // already done
  assert.equal((await listPending(db)).length, 0);
  await voidSale(db, sid);
  assert.equal(await stock(), 24000);
  const id2 = await holdSale(db, [line(sardines, 2000)], '', true);
  assert.equal(await stock(), 22000);
  await cancelPending(db, id2);
  assert.equal(await stock(), 24000);
  const id3 = await holdSale(db, [line(sardines, 2000)], '', false); // no hold
  assert.equal(await stock(), 24000);
  await confirmPendingSale(db, id3, 99999);
  assert.equal(await stock(), 22000);
});

test('pending e-load becomes a load record when paid', async () => {
  const { db } = await withItems();
  const id = await holdLoad(db, { kind: 'load', provider: 'smart', number: '0917 123 4567', amount: 5000, fee: 500, ref: null, receipt: null, note: null, personId: null }, 'Promo');
  await assert.rejects(holdLoad(db, { kind: 'load', provider: 'gcash', number: '09171234567', amount: 5000, fee: 0, ref: null, receipt: null, note: null, personId: null }, ''));
  assert.equal((await listPending(db))[0].number, '09171234567');
  await confirmPendingLoad(db, id);
  assert.equal((await db.getFirstAsync<any>("SELECT COUNT(*) AS n FROM load_tx", []))!.n, 1);
  assert.equal((await listPending(db)).length, 0);
});

test('graph series: one point per day or month', async () => {
  const { db, sardines } = await withItems();
  const t = new Date(2026, 10, 5, 10).getTime();
  await recordSale(db, [line(sardines, 2000)], 5000, t);
  await recordSale(db, [line(sardines, 1000)], 2500, new Date(2026, 10, 20).getTime());
  const m = await salesSeries(db, 'month', t);
  assert.equal(m.sales.length, 30); assert.equal(m.sales[4], 5000); assert.equal(m.profit[4], 1000); assert.equal(m.sales[19], 2500);
  const y = await salesSeries(db, 'year', t);
  assert.equal(y.sales.length, 12); assert.equal(y.sales[10], 7500);
});

import { baseScale, clampView, cropRect, zoomBy } from '../src/crop';
test('crop maths: the square stays inside the picture and zoom keeps it covered', () => {
  const w = 1200, h = 900, F = 360;
  const r0 = cropRect({ zoom: 1, ox: 0, oy: 0 }, w, h, F);
  assert.deepEqual(r0, { originX: 150, originY: 0, width: 900, height: 900 });
  const z = zoomBy({ zoom: 1, ox: 0, oy: 0 }, 2, w, h, F);
  assert.equal(cropRect(z, w, h, F).width, 450);
  // dragging far away is stopped at the picture edge
  const far = clampView({ zoom: 1, ox: 9999, oy: 9999 }, w, h, F);
  const r1 = cropRect(far, w, h, F);
  assert.equal(r1.originX, 0); assert.equal(r1.originY, 0);
  const far2 = clampView({ zoom: 9, ox: -9999, oy: -9999 }, w, h, F);
  assert.equal(far2.zoom, 5);
  const r2 = cropRect(far2, w, h, F);
  assert.ok(r2.originX + r2.width <= w && r2.originY + r2.height <= h);
  assert.ok(baseScale(w, h, F) > 0);
});

import { addPersonPhoto, listPersonPhotos, savePerson as savePerson2, setPersonPhoto, recordPayment, addManualDebt, removePersonPhoto } from '../src/utang';
import { exportData, photoNames, importData } from '../src/backup';
test('photos of a person, family and a payment survive backup and restore', async () => {
  const { db } = await withItems();
  const id = await savePerson2(db, { name: 'Rosa', phone: null, limit_amount: null });
  await setPersonPhoto(db, id, 'rosa.jpg', 'rosa-s.jpg');
  const pid = await addPersonPhoto(db, id, 'Anak', 'anak.jpg', 'anak-s.jpg');
  await addManualDebt(db, id, 'old', 5000);
  await recordPayment(db, id, 1000, null, Date.now(), 'proof.jpg');
  assert.equal((await listPersonPhotos(db, id)).length, 1);
  const data = await exportData(db);
  const names = photoNames(data);
  for (const n of ['rosa.jpg', 'rosa-s.jpg', 'anak.jpg', 'anak-s.jpg', 'proof.jpg']) assert.ok(names.includes(n), n);
  const other = open(); await migrate(other);
  await importData(other, JSON.parse(JSON.stringify(data)));
  assert.equal((await listPersonPhotos(other, id))[0].label, 'Anak');
  assert.equal((await other.getFirstAsync<any>('SELECT photo FROM payments', []))!.photo, 'proof.jpg');
  await removePersonPhoto(other, pid);
  assert.equal((await listPersonPhotos(other, id)).length, 0);
});

import { gridItems, stockHistory, undoStockChange } from '../src/db';
import { matchRank } from '../src/search';
test('forgiving search: parts of words, typos, and best sellers first', async () => {
  assert.equal(matchRank('dine', 'Sardines'), 0);
  assert.equal(matchRank('chi', 'Potato chips'), 0);
  assert.equal(matchRank('sardinas', 'Sardines'), 1);
  assert.equal(matchRank('potatu chips', 'Potato chips'), 1);
  assert.equal(matchRank('xyz', 'Sardines'), null);
  assert.equal(matchRank('ca', 'Sardines'), null);
  const { db } = await withItems();
  await saveItem(db, item({ name: 'Chippy', price: 800, cost: 600 }));
  await saveItem(db, item({ name: 'Potato chips', price: 2000, cost: 1500 }));
  assert.deepEqual((await searchItems(db, 'chi')).map((i) => i.name), ['Chippy', 'Potato chips']);
  const pc = (await searchItems(db, 'Potato'))[0];
  await recordSale(db, [line(pc, 1000)], 2000);
  assert.deepEqual((await searchItems(db, 'chi')).map((i) => i.name), ['Potato chips', 'Chippy']); // sold recently: first
  assert.equal((await searchItems(db, 'sardinas'))[0].name, 'Sardines');
  assert.equal((await gridItems(db))[0].name, 'Potato chips');
});

test('stock changes are written down and can be undone', async () => {
  const { db, sardines } = await withItems();
  await saveItem(db, item({ name: 'Sardines', price: 2500, cost: 2000, stock: 48000 }), sardines.id);
  const h = await stockHistory(db, sardines.id);
  assert.equal(h.length, 1); assert.equal(h[0].delta, 24000); assert.equal(h[0].after, 48000);
  await recordSale(db, [line((await searchItems(db, 'Sar'))[0], 1000)], 2500); // a sale after the change
  assert.equal(await undoStockChange(db, sardines.id), 24000);
  assert.equal((await db.getFirstAsync<any>('SELECT stock FROM items WHERE id = ?', [sardines.id]))!.stock, 23000);
  assert.equal(await undoStockChange(db, sardines.id), null); // nothing left to undo
});
