import { CartLine, cartLineTotal, Db, getItem, Item, recordSale, stockUsed, unitPrice } from './db';
import { LoadInput, normalizeNumber, recordLoad } from './load';

export interface PendingRow {
  id: number;
  created_at: number;
  kind: 'sale' | 'load';
  note: string | null;
  number: string | null;
  payload: string;
  total: number;
  hold: number;
  status: 'open' | 'done' | 'cancelled';
  done_at: number | null;
  sale_id: number | null;
}
interface SaleLineJson { item_id: number; name: string; pack: boolean; qty: number; price: number; amount: number | null; used: number; total: number }

export const pendingLines = (row: PendingRow): SaleLineJson[] => (row.kind === 'sale' ? JSON.parse(row.payload) : []);
export const pendingLoad = (row: PendingRow): LoadInput => JSON.parse(row.payload);

/**
 * Puts the cart aside until it is paid. With `hold`, the stock is taken off now so the same items
 * cannot be sold twice; it is given back if the order is cancelled. Prices are kept as they were.
 */
export async function holdSale(db: Db, cart: CartLine[], note: string, hold: boolean, now = Date.now()) {
  if (!cart.length) throw new Error('The cart is empty.');
  const lines: SaleLineJson[] = cart.map((l) => ({
    item_id: l.item.id, name: l.item.name, pack: l.pack, qty: l.qty, price: unitPrice(l), amount: l.amount,
    used: stockUsed(l), total: cartLineTotal({ ...l, price: unitPrice(l) }),
  }));
  const total = lines.reduce((s, l) => s + l.total, 0);
  let id = 0;
  await db.withExclusiveTransactionAsync(async (tx) => {
    const r = await tx.runAsync(
      'INSERT INTO pending (created_at,kind,note,payload,total,hold) VALUES (?,?,?,?,?,?)',
      [now, 'sale', note.trim() || null, JSON.stringify(lines), total, hold ? 1 : 0]);
    id = r.lastInsertRowId;
    if (hold) for (const l of lines) await tx.runAsync('UPDATE items SET stock = stock - ? WHERE id = ?', [l.used, l.item_id]);
  });
  return id;
}

/** An e-load waiting for the customer's payment, for example a promo to load on a number. */
export async function holdLoad(db: Db, input: LoadInput, note: string, now = Date.now()) {
  if (!(input.amount > 0)) throw new Error('Please type the amount.');
  if (input.kind !== 'load' || input.provider === 'gcash') throw new Error('Only e-load for Smart, Globe and DITO can wait as pending.');
  const number = input.number ? normalizeNumber(input.number) : null;
  if (!number) throw new Error('The mobile number should look like 0917 123 4567.');
  const r = await db.runAsync(
    'INSERT INTO pending (created_at,kind,note,number,payload,total,hold) VALUES (?,?,?,?,?,?,0)',
    [now, 'load', note.trim() || null, number, JSON.stringify({ ...input, number, personId: null }), input.amount + input.fee]);
  return r.lastInsertRowId;
}

export const listPending = (db: Db) =>
  db.getAllAsync<PendingRow>("SELECT * FROM pending WHERE status = 'open' ORDER BY created_at, id", []);
export const pendingCount = async (db: Db) =>
  (await db.getFirstAsync<{ n: number }>("SELECT COUNT(*) AS n FROM pending WHERE status = 'open'", []))?.n ?? 0;

export async function cancelPending(db: Db, id: number, now = Date.now()) {
  await db.withExclusiveTransactionAsync(async (tx) => {
    const row = await tx.getFirstAsync("SELECT * FROM pending WHERE id = ? AND status = 'open'", [id]) as PendingRow | null;
    if (!row) return;
    if (row.kind === 'sale' && row.hold) {
      for (const l of pendingLines(row)) await tx.runAsync('UPDATE items SET stock = stock + ? WHERE id = ?', [l.used, l.item_id]);
    }
    await tx.runAsync("UPDATE pending SET status = 'cancelled', done_at = ? WHERE id = ?", [now, id]);
  });
}

/** Payment arrived: the order becomes a normal sale (cash, or on a person's utang) at the prices it was saved with. */
export async function confirmPendingSale(db: Db, id: number, cash: number, personId?: number, now = Date.now()) {
  const row = await db.getFirstAsync<PendingRow>("SELECT * FROM pending WHERE id = ? AND status = 'open' AND kind = 'sale'", [id]);
  if (!row) throw new Error('This pending order was already finished or cancelled.');
  const cart: CartLine[] = [];
  for (const l of pendingLines(row)) {
    const item = (await getItem(db, l.item_id)) as Item | null;
    if (!item) throw new Error(`"${l.name}" is no longer in the item list.`);
    cart.push({ item, pack: l.pack, qty: l.qty, amount: l.amount, price: l.price });
  }
  return recordSale(db, cart, cash, now, personId, { skipStock: !!row.hold, pendingId: id });
}

export async function confirmPendingLoad(db: Db, id: number, now = Date.now()) {
  const row = await db.getFirstAsync<PendingRow>("SELECT * FROM pending WHERE id = ? AND status = 'open' AND kind = 'load'", [id]);
  if (!row) throw new Error('This pending order was already finished or cancelled.');
  const loadId = await recordLoad(db, pendingLoad(row), now);
  await db.runAsync("UPDATE pending SET status = 'done', done_at = ? WHERE id = ?", [now, id]);
  return loadId;
}
