import type { Db, Item } from './db';
import { lineTotal, periodRange } from './format';

/** Peso price that keeps the same markup after the cost went up. Whole pesos, rounded up. */
export function suggestRaise(price: number, oldCost: number, newCost: number): number | null {
  if (!(oldCost > 0) || !(newCost > oldCost) || !(price > 0)) return null;
  const next = Math.ceil((newCost * price) / oldCost / 100) * 100;
  return next > price ? next : null;
}

export interface RestockLine {
  itemId: number;
  qty: number; // thousandths
  costEach?: number | null; // centavos per piece / kg / liter
  total?: number | null; // centavos paid for the whole line; used when costEach is not given
}
export interface RestockResult {
  itemId: number;
  name: string;
  costUp: { oldCost: number; newCost: number; price: number; suggested: number } | null;
  raisedTo: number | null; // set when the price was raised automatically
}

/** Adds delivered stock, writes the purchase down, and updates the cost. Everything is saved together or not at all. */
export async function restock(db: Db, lines: RestockLine[], autoRaise = false, now = Date.now()): Promise<RestockResult[]> {
  if (!lines.length) throw new Error('Add at least one item.');
  const out: RestockResult[] = [];
  await db.withExclusiveTransactionAsync(async (tx) => {
    for (const l of lines) {
      if (!(l.qty > 0)) throw new Error('The quantity must be more than zero.');
      const it = (await tx.getFirstAsync('SELECT * FROM items WHERE id = ? AND archived = 0', [l.itemId])) as Item | null;
      if (!it) throw new Error('One of the items is no longer in your list.');
      let each = l.costEach ?? null;
      if (each === null && l.total != null) each = Math.round((l.total * 1000) / l.qty);
      const newCost = each !== null && each > 0 ? each : it.cost;
      const total = l.total ?? lineTotal(newCost, l.qty);
      const after = it.stock + l.qty;
      const log = await tx.runAsync('INSERT INTO stock_log (item_id,changed_at,delta,after) VALUES (?,?,?,?)', [it.id, now, l.qty, after]);
      await tx.runAsync('INSERT INTO purchases (created_at,item_id,name,unit,qty,cost_each,total,log_id) VALUES (?,?,?,?,?,?,?,?)',
        [now, it.id, it.name, it.unit, l.qty, newCost, total, log.lastInsertRowId]);
      let price = it.price;
      let costUp: RestockResult['costUp'] = null;
      let raisedTo: number | null = null;
      const suggested = suggestRaise(it.price, it.cost, newCost);
      if (suggested !== null) {
        if (autoRaise) { price = suggested; raisedTo = suggested; } else costUp = { oldCost: it.cost, newCost, price: it.price, suggested };
      }
      await tx.runAsync('UPDATE items SET stock = ?, cost = ?, price = ? WHERE id = ?', [after, newCost, price, it.id]);
      if (newCost !== it.cost || price !== it.price) {
        await tx.runAsync('INSERT INTO price_history (item_id,changed_at,old_price,new_price,old_cost,new_cost) VALUES (?,?,?,?,?,?)',
          [it.id, now, it.price, price, it.cost, newCost]);
      }
      out.push({ itemId: it.id, name: it.name, costUp, raisedTo });
    }
  });
  return out;
}

/** Sets a new selling price and writes it into the price log. */
export async function setPrice(db: Db, itemId: number, price: number, now = Date.now()) {
  if (!(price > 0)) throw new Error('The price must be more than zero.');
  const it = await db.getFirstAsync<{ price: number; cost: number }>('SELECT price, cost FROM items WHERE id = ?', [itemId]);
  if (!it || it.price === price) return;
  await db.runAsync('UPDATE items SET price = ? WHERE id = ?', [price, itemId]);
  await db.runAsync('INSERT INTO price_history (item_id,changed_at,old_price,new_price,old_cost,new_cost) VALUES (?,?,?,?,?,?)',
    [itemId, now, it.price, price, it.cost, it.cost]);
}

export interface Purchase {
  id: number; created_at: number; item_id: number; name: string; unit: string;
  qty: number; cost_each: number; total: number; voided_at: number | null;
}

/** Takes a wrong purchase back: the stock goes down again and the entry is marked cancelled. */
export async function voidPurchase(db: Db, id: number, now = Date.now()) {
  await db.withExclusiveTransactionAsync(async (tx) => {
    const p = (await tx.getFirstAsync('SELECT * FROM purchases WHERE id = ? AND voided_at IS NULL', [id])) as (Purchase & { log_id: number | null }) | null;
    if (!p) return;
    await tx.runAsync('UPDATE items SET stock = stock - ? WHERE id = ?', [p.qty, p.item_id]);
    await tx.runAsync('UPDATE purchases SET voided_at = ? WHERE id = ?', [now, id]);
    if (p.log_id) await tx.runAsync('UPDATE stock_log SET undone = 1 WHERE id = ?', [p.log_id]);
  });
}

export const purchasesBetween = (db: Db, from: number, to: number) =>
  db.getAllAsync<Purchase>(
    'SELECT id,created_at,item_id,name,unit,qty,cost_each,total,voided_at FROM purchases WHERE created_at >= ? AND created_at < ? ORDER BY created_at DESC, id DESC', [from, to]);

export interface BoughtRow { name: string; unit: string; qty: number; total: number }
export async function purchaseSummary(db: Db, from: number, to: number) {
  const spent = (await db.getFirstAsync<{ v: number | null }>(
    'SELECT SUM(total) AS v FROM purchases WHERE voided_at IS NULL AND created_at >= ? AND created_at < ?', [from, to]))?.v ?? 0;
  const items = await db.getAllAsync<BoughtRow>(
    `SELECT MAX(name) AS name, unit, SUM(qty) AS qty, SUM(total) AS total FROM purchases
     WHERE voided_at IS NULL AND created_at >= ? AND created_at < ? GROUP BY item_id ORDER BY total DESC`, [from, to]);
  return { spent, items };
}

/** What the stock on your shelf cost you. */
export async function stockWorth(db: Db) {
  const rows = await db.getAllAsync<{ stock: number; cost: number }>('SELECT stock, cost FROM items WHERE archived = 0 AND stock > 0', []);
  return rows.reduce((s, r) => s + lineTotal(r.cost, r.stock), 0);
}

/** The last quantity bought for each item, to prefill the buy list. */
export async function lastBought(db: Db) {
  const rows = await db.getAllAsync<{ item_id: number; qty: number }>(
    `SELECT p.item_id, p.qty FROM purchases p WHERE p.voided_at IS NULL
     AND p.id = (SELECT MAX(id) FROM purchases WHERE item_id = p.item_id AND voided_at IS NULL)`, []);
  return new Map(rows.map((r) => [r.item_id, r.qty]));
}

// ---- Mass price change ----
export type MassMode = 'add' | 'pct' | 'set';
export interface PriceChange { id: number; name: string; old: number; next: number }

/** Preview of the new prices. Percent changes round to the nearest 50 centavos. Items that would not change are left out. */
export function previewMassPrice(items: Item[], mode: MassMode, value: number): PriceChange[] {
  const out: PriceChange[] = [];
  for (const it of items) {
    let next = it.price;
    if (mode === 'add') next = it.price + value;
    else if (mode === 'set') next = value;
    else next = Math.max(50, Math.round((it.price * (1 + value / 10000)) / 50) * 50);
    if (next > 0 && next !== it.price) out.push({ id: it.id, name: it.name, old: it.price, next });
  }
  return out;
}

export async function applyMassPrice(db: Db, changes: PriceChange[], note = '', now = Date.now()) {
  if (!changes.length) throw new Error('No prices would change.');
  await db.withExclusiveTransactionAsync(async (tx) => {
    for (const c of changes) {
      const it = (await tx.getFirstAsync('SELECT price, cost FROM items WHERE id = ?', [c.id])) as { price: number; cost: number } | null;
      if (!it) continue;
      await tx.runAsync('UPDATE items SET price = ? WHERE id = ?', [c.next, c.id]);
      await tx.runAsync('INSERT INTO price_history (item_id,changed_at,old_price,new_price,old_cost,new_cost) VALUES (?,?,?,?,?,?)',
        [c.id, now, it.price, c.next, it.cost, it.cost]);
    }
    await tx.runAsync('INSERT INTO mass_price (created_at,note,payload) VALUES (?,?,?)', [now, note, JSON.stringify(changes)]);
  });
}

export const lastMassPrice = (db: Db) =>
  db.getFirstAsync<{ id: number; created_at: number; note: string | null; payload: string }>(
    'SELECT * FROM mass_price WHERE undone = 0 ORDER BY id DESC LIMIT 1', []);

/** Puts back the old prices of the last mass change. An item whose price was changed again since then is left alone. */
export async function undoMassPrice(db: Db, now = Date.now()) {
  const last = await lastMassPrice(db);
  let restored = 0, skipped = 0;
  if (!last) return { restored, skipped };
  await db.withExclusiveTransactionAsync(async (tx) => {
    for (const c of JSON.parse(last.payload) as PriceChange[]) {
      const it = (await tx.getFirstAsync('SELECT price, cost FROM items WHERE id = ?', [c.id])) as { price: number; cost: number } | null;
      if (!it || it.price !== c.next) { skipped++; continue; }
      await tx.runAsync('UPDATE items SET price = ? WHERE id = ?', [c.old, c.id]);
      await tx.runAsync('INSERT INTO price_history (item_id,changed_at,old_price,new_price,old_cost,new_cost) VALUES (?,?,?,?,?,?)',
        [c.id, now, it.price, c.old, it.cost, it.cost]);
      restored++;
    }
    await tx.runAsync('UPDATE mass_price SET undone = 1 WHERE id = ?', [last.id]);
  });
  return { restored, skipped };
}

// ---- End-of-day cash count ----
export interface CashParts { cashSales: number; payments: number; loadCash: number; expenses: number }
/** Cash that came in and went out of the drawer during the day. Utang sales and e-load on utang are not cash. */
export async function cashParts(db: Db, now = Date.now()): Promise<CashParts> {
  const [from, to] = periodRange('day', now);
  const one = async (sql: string) => (await db.getFirstAsync<{ v: number | null }>(sql, [from, to]))?.v ?? 0;
  const cashSales = await one("SELECT SUM(total) AS v FROM sales WHERE voided_at IS NULL AND kind = 'cash' AND created_at >= ? AND created_at < ?");
  const payments = await one('SELECT SUM(amount) AS v FROM payments WHERE voided_at IS NULL AND created_at >= ? AND created_at < ?');
  const loadCash = await one(`SELECT SUM(CASE kind WHEN 'cashout' THEN -amount ELSE amount + fee END) AS v FROM load_tx
    WHERE voided_at IS NULL AND person_id IS NULL AND created_at >= ? AND created_at < ?`);
  const expenses = await one('SELECT SUM(amount) AS v FROM expenses WHERE voided_at IS NULL AND created_at >= ? AND created_at < ?');
  return { cashSales, payments, loadCash, expenses };
}
export const expectedCash = (start: number, p: CashParts) => start + p.cashSales + p.payments + p.loadCash - p.expenses;

export async function saveCashCount(db: Db, start: number, counted: number, expected: number, now = Date.now()) {
  if (start < 0 || counted < 0) throw new Error('The amounts cannot be negative.');
  await db.runAsync('INSERT INTO cash_count (created_at,start_cash,counted,expected) VALUES (?,?,?,?)', [now, start, counted, expected]);
}
export const lastCashCount = (db: Db) =>
  db.getFirstAsync<{ created_at: number; counted: number; expected: number; start_cash: number }>(
    'SELECT * FROM cash_count ORDER BY id DESC LIMIT 1', []);

/** Buy list as plain text for the Share button. */
export function buyListText(rows: { name: string; qty: string; unit: string }[], date: string) {
  return `Buy list ${date}\n` + rows.map((r) => `- ${r.name}: ${r.qty} ${r.unit}`).join('\n');
}
