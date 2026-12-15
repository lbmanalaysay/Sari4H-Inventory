import { matchRank } from './search';
import { cleanBarcode, lineTotal, qtyText, validIsoDate } from './format';

type Param = string | number | null;
export interface Db {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, params: Param[]): Promise<{ lastInsertRowId: number; changes: number }>;
  getAllAsync<T>(sql: string, params: Param[]): Promise<T[]>;
  getFirstAsync<T>(sql: string, params: Param[]): Promise<T | null>;
  withExclusiveTransactionAsync(task: (tx: any) => Promise<void>): Promise<void>;
}

export type Unit = 'pc' | 'kg' | 'L';
/** kg and liters are sold in parts; pieces are whole numbers. */
export const isMeasured = (u: Unit) => u !== 'pc';
export const unitWord = (u: Unit, pack = false, plural = false) => (pack ? 'pack' : u === 'kg' ? 'kg' : u === 'L' ? 'L' : plural ? 'pcs' : 'pc');
export interface ItemInput {
  name: string;
  barcode: string | null;
  unit: Unit;
  price: number;
  cost: number;
  stock: number;
  low_at: number;
  pack_size: number | null; // pieces in one pack
  pack_price: number | null;
  pack_barcode: string | null;
  photo: string | null;
  thumb: string | null;
  expiry: string | null; // YYYY-MM-DD
  fav: number; // 1 = shown as a quick button on the Sell screen
  bulk_qty?: number | null; // thousandths: from this quantity the bulk price applies
  bulk_price?: number | null; // price per piece (or kg, or liter) at the bulk quantity
}
export interface Item extends ItemInput {
  id: number;
  deleted_at?: number | null;
}
export interface CartLine {
  item: Item;
  pack: boolean;
  qty: number; // thousandths
  price?: number | null; // one-time price per unit for this sale only (centavos)
  amount: number | null; // set when the customer buys by peso amount ("20 pesos of rice")
}
export interface Sale {
  id: number;
  created_at: number;
  total: number;
  cash: number;
  voided_at: number | null;
  kind: 'cash' | 'utang';
  person_id: number | null;
  person_name?: string | null;
}
export interface SaleLine {
  id: number;
  sale_id: number;
  name: string;
  unit: Unit;
  pack: number;
  qty: number;
  price: number;
  total: number;
}

// To change the database later, add a new entry. Never edit an old one: phones already ran it.
export const MIGRATIONS = [
  `CREATE TABLE items (
     id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, barcode TEXT, unit TEXT NOT NULL,
     price INTEGER NOT NULL, cost INTEGER NOT NULL DEFAULT 0, stock INTEGER NOT NULL DEFAULT 0,
     low_at INTEGER NOT NULL DEFAULT 0, pack_size INTEGER, pack_price INTEGER, pack_barcode TEXT,
     photo TEXT, thumb TEXT, archived INTEGER NOT NULL DEFAULT 0);
   CREATE UNIQUE INDEX items_barcode ON items(barcode) WHERE barcode IS NOT NULL;
   CREATE UNIQUE INDEX items_pack_barcode ON items(pack_barcode) WHERE pack_barcode IS NOT NULL;
   CREATE INDEX items_name ON items(archived, name COLLATE NOCASE);
   CREATE TABLE sales (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL,
     total INTEGER NOT NULL, cash INTEGER NOT NULL, voided_at INTEGER);
   CREATE INDEX sales_date ON sales(created_at);
   CREATE TABLE sale_lines (id INTEGER PRIMARY KEY AUTOINCREMENT, sale_id INTEGER NOT NULL REFERENCES sales(id),
     item_id INTEGER NOT NULL REFERENCES items(id), name TEXT NOT NULL, unit TEXT NOT NULL, pack INTEGER NOT NULL,
     qty INTEGER NOT NULL, price INTEGER NOT NULL, cost INTEGER NOT NULL, total INTEGER NOT NULL,
     stock_used INTEGER NOT NULL);
   CREATE INDEX sale_lines_sale ON sale_lines(sale_id);
   CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);`,
  // Stage 2: utang, load and GCash, expenses, expiry dates, quick items.
  `ALTER TABLE items ADD COLUMN expiry TEXT;
   ALTER TABLE items ADD COLUMN fav INTEGER NOT NULL DEFAULT 0;
   ALTER TABLE sales ADD COLUMN kind TEXT NOT NULL DEFAULT 'cash';
   ALTER TABLE sales ADD COLUMN person_id INTEGER;
   CREATE TABLE persons (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, phone TEXT, limit_amount INTEGER,
     created_at INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE debt_entries (id INTEGER PRIMARY KEY AUTOINCREMENT, person_id INTEGER NOT NULL REFERENCES persons(id),
     created_at INTEGER NOT NULL, description TEXT NOT NULL, amount INTEGER NOT NULL, paid INTEGER NOT NULL DEFAULT 0,
     sale_id INTEGER, load_id INTEGER, voided_at INTEGER);
   CREATE INDEX debt_person ON debt_entries(person_id, created_at);
   CREATE INDEX debt_sale ON debt_entries(sale_id);
   CREATE TABLE payments (id INTEGER PRIMARY KEY AUTOINCREMENT, person_id INTEGER NOT NULL REFERENCES persons(id),
     created_at INTEGER NOT NULL, amount INTEGER NOT NULL, note TEXT, voided_at INTEGER);
   CREATE INDEX payments_person ON payments(person_id, created_at);
   CREATE TABLE payment_allocations (payment_id INTEGER NOT NULL REFERENCES payments(id),
     entry_id INTEGER NOT NULL REFERENCES debt_entries(id), amount INTEGER NOT NULL);
   CREATE INDEX alloc_payment ON payment_allocations(payment_id);
   CREATE TABLE wallets (key TEXT PRIMARY KEY, balance INTEGER NOT NULL DEFAULT 0, low_at INTEGER NOT NULL DEFAULT 0);
   INSERT INTO wallets (key, balance, low_at) VALUES ('gcash', 0, 50000), ('smart', 0, 10000), ('globe', 0, 10000), ('dito', 0, 10000);
   CREATE TABLE load_tx (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL, kind TEXT NOT NULL,
     provider TEXT NOT NULL, number TEXT, amount INTEGER NOT NULL, fee INTEGER NOT NULL DEFAULT 0, ref TEXT, receipt TEXT,
     note TEXT, person_id INTEGER, wallet_delta INTEGER NOT NULL, voided_at INTEGER);
   CREATE INDEX load_date ON load_tx(created_at);
   CREATE INDEX load_ref ON load_tx(ref);
   CREATE TABLE expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL, amount INTEGER NOT NULL,
     note TEXT NOT NULL, voided_at INTEGER);
   CREATE INDEX expenses_date ON expenses(created_at);`,
  `CREATE TABLE price_history (id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL, changed_at INTEGER NOT NULL,
     old_price INTEGER NOT NULL, new_price INTEGER NOT NULL, old_cost INTEGER NOT NULL, new_cost INTEGER NOT NULL);
   CREATE INDEX price_history_item ON price_history(item_id, changed_at);`,
  // v1.3: bulk price, pending orders, photos of people and payments.
  `ALTER TABLE items ADD COLUMN bulk_qty INTEGER;
   ALTER TABLE items ADD COLUMN bulk_price INTEGER;
   ALTER TABLE persons ADD COLUMN photo TEXT;
   ALTER TABLE persons ADD COLUMN thumb TEXT;
   ALTER TABLE payments ADD COLUMN photo TEXT;
   CREATE TABLE person_photos (id INTEGER PRIMARY KEY AUTOINCREMENT, person_id INTEGER NOT NULL, label TEXT NOT NULL,
     photo TEXT NOT NULL, thumb TEXT, created_at INTEGER NOT NULL);
   CREATE INDEX person_photos_person ON person_photos(person_id);
   CREATE TABLE pending (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL, kind TEXT NOT NULL, note TEXT,
     number TEXT, payload TEXT NOT NULL, total INTEGER NOT NULL, hold INTEGER NOT NULL DEFAULT 1,
     status TEXT NOT NULL DEFAULT 'open', done_at INTEGER, sale_id INTEGER);
   CREATE INDEX pending_status ON pending(status, created_at);`,
  // v1.0.0: every manual stock change is written down, so a wrong entry can be undone in one tap.
  `CREATE TABLE stock_log (id INTEGER PRIMARY KEY AUTOINCREMENT, item_id INTEGER NOT NULL, changed_at INTEGER NOT NULL,
     delta INTEGER NOT NULL, after INTEGER NOT NULL, undone INTEGER NOT NULL DEFAULT 0);
   CREATE INDEX stock_log_item ON stock_log(item_id, id);`,
  // v1.1.0: stock purchases, recently deleted items, mass price changes, end-of-day cash count.
  `ALTER TABLE items ADD COLUMN deleted_at INTEGER;
   ALTER TABLE items ADD COLUMN del_barcode TEXT;
   ALTER TABLE items ADD COLUMN del_pack_barcode TEXT;
   CREATE TABLE purchases (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL, item_id INTEGER NOT NULL,
     name TEXT NOT NULL, unit TEXT NOT NULL, qty INTEGER NOT NULL, cost_each INTEGER NOT NULL, total INTEGER NOT NULL,
     log_id INTEGER, voided_at INTEGER);
   CREATE INDEX purchases_date ON purchases(created_at);
   CREATE TABLE mass_price (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL, note TEXT,
     payload TEXT NOT NULL, undone INTEGER NOT NULL DEFAULT 0);
   CREATE TABLE cash_count (id INTEGER PRIMARY KEY AUTOINCREMENT, created_at INTEGER NOT NULL, start_cash INTEGER NOT NULL,
     counted INTEGER NOT NULL, expected INTEGER NOT NULL);`,
];
export const SCHEMA_VERSION = MIGRATIONS.length;

export async function migrate(db: Db) {
  await db.execAsync('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  const row = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version', []);
  for (let v = row?.user_version ?? 0; v < MIGRATIONS.length; v++) {
    await db.withExclusiveTransactionAsync(async (tx) => {
      await tx.execAsync(MIGRATIONS[v]);
      await tx.execAsync(`PRAGMA user_version = ${v + 1}`);
    });
  }
}

/** How many times each item was sold in the last 30 days, so favourites come first. */
export async function popularity(db: Db, now = Date.now()) {
  const rows = await db.getAllAsync<{ id: number; n: number }>(
    `SELECT l.item_id AS id, COUNT(*) AS n FROM sale_lines l JOIN sales s ON s.id = l.sale_id
     WHERE s.voided_at IS NULL AND s.created_at >= ? GROUP BY l.item_id`, [now - 30 * 86400000]);
  return new Map(rows.map((r) => [r.id, r.n]));
}

export async function searchItems(db: Db, text: string) {
  const q = text.trim();
  const all = await db.getAllAsync<Item>('SELECT * FROM items WHERE archived = 0 ORDER BY name COLLATE NOCASE', []);
  if (!q) return all;
  const pop = await popularity(db);
  const code = cleanBarcode(q);
  const ranked: { item: Item; rank: number }[] = [];
  for (const item of all) {
    const rank = item.barcode === code || item.pack_barcode === code ? -1 : matchRank(q, item.name);
    if (rank !== null) ranked.push({ item, rank });
  }
  ranked.sort((a, b) => a.rank - b.rank || (pop.get(b.item.id) ?? 0) - (pop.get(a.item.id) ?? 0)); // stable: names stay A to Z
  return ranked.map((r) => r.item);
}

/** For the picture grid: pinned items, then best sellers, then the rest A to Z. */
export async function gridItems(db: Db) {
  const all = await db.getAllAsync<Item>('SELECT * FROM items WHERE archived = 0 ORDER BY name COLLATE NOCASE', []);
  const pop = await popularity(db);
  return all.sort((a, b) => b.fav - a.fav || (pop.get(b.id) ?? 0) - (pop.get(a.id) ?? 0));
}

export async function findByBarcode(db: Db, code: string) {
  const c = cleanBarcode(code);
  const item = await db.getFirstAsync<Item>(
    'SELECT * FROM items WHERE archived = 0 AND (barcode = ? OR pack_barcode = ?)',
    [c, c],
  );
  return item ? { item, pack: item.pack_barcode === c && !!item.pack_size } : null;
}

export async function priceHistory(db: Db, itemId: number, limit = 5) {
  return db.getAllAsync<{ changed_at: number; old_price: number; new_price: number; old_cost: number; new_cost: number }>(
    'SELECT changed_at,old_price,new_price,old_cost,new_cost FROM price_history WHERE item_id = ? ORDER BY changed_at DESC, id DESC LIMIT ?', [itemId, limit]);
}

export async function saveItem(db: Db, input: ItemInput, id?: number) {
  const barcode = input.barcode ? cleanBarcode(input.barcode) || null : null;
  const packBarcode = input.pack_size && input.pack_barcode ? cleanBarcode(input.pack_barcode) || null : null;
  if (!input.name.trim()) throw new Error('Please type the item name.');
  if (input.expiry && !validIsoDate(input.expiry)) throw new Error('The expiry date must look like 2026-12-31.');
  const bq = input.bulk_qty ?? null, bp = input.bulk_price ?? null;
  if ((bq === null) !== (bp === null)) throw new Error('For a bulk price, type both the quantity and the price.');
  if (bq !== null && (bq <= 0 || bp! <= 0)) throw new Error('The bulk quantity and price must be more than zero.');
  if (barcode && barcode === packBarcode) throw new Error('Piece and pack barcodes must be different.');
  for (const code of [barcode, packBarcode]) {
    if (!code) continue;
    const other = await findByBarcode(db, code);
    if (other && other.item.id !== id) throw new Error(`Barcode ${code} is already used by "${other.item.name}".`);
  }
  const values: Param[] = [
    input.name.trim(), barcode, input.unit, input.price, input.cost, input.stock, input.low_at,
    input.pack_size, input.pack_price, packBarcode, input.photo, input.thumb, input.expiry || null, input.fav ? 1 : 0, bq, bp,
  ];
  const cols = 'name,barcode,unit,price,cost,stock,low_at,pack_size,pack_price,pack_barcode,photo,thumb,expiry,fav,bulk_qty,bulk_price'.split(',');
  if (id) {
    const old = await db.getFirstAsync<{ price: number; cost: number; stock: number }>('SELECT price, cost, stock FROM items WHERE id = ?', [id]);
    if (old && old.stock !== input.stock) {
      await db.runAsync('INSERT INTO stock_log (item_id,changed_at,delta,after) VALUES (?,?,?,?)', [id, Date.now(), input.stock - old.stock, input.stock]);
    }
    if (old && (old.price !== input.price || old.cost !== input.cost)) {
      await db.runAsync('INSERT INTO price_history (item_id,changed_at,old_price,new_price,old_cost,new_cost) VALUES (?,?,?,?,?,?)',
        [id, Date.now(), old.price, input.price, old.cost, input.cost]);
    }
    await db.runAsync(`UPDATE items SET ${cols.map((c) => c + ' = ?').join(',')} WHERE id = ?`, [...values, id]);
    return id;
  }
  const r = await db.runAsync(
    `INSERT INTO items (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
    values,
  );
  return r.lastInsertRowId;
}

/** Items are hidden, not erased, so old sales stay intact and the item can come back for 30 days. */
export async function removeItem(db: Db, id: number, now = Date.now()) {
  await db.runAsync(
    `UPDATE items SET archived = 1, fav = 0, deleted_at = ?, del_barcode = barcode, del_pack_barcode = pack_barcode,
     barcode = NULL, pack_barcode = NULL WHERE id = ?`,
    [now, id],
  );
}

export const DELETED_DAYS = 30;
export const listDeleted = (db: Db) =>
  db.getAllAsync<Item>('SELECT * FROM items WHERE archived = 1 AND deleted_at IS NOT NULL ORDER BY deleted_at DESC', []);

/** Brings a deleted item back. Its barcodes return unless another item uses them now. */
export async function restoreItem(db: Db, id: number) {
  const it = await db.getFirstAsync<{ del_barcode: string | null; del_pack_barcode: string | null }>(
    'SELECT del_barcode, del_pack_barcode FROM items WHERE id = ? AND archived = 1', [id]);
  if (!it) return;
  const free = async (code: string | null) => (code && !(await findByBarcode(db, code)) ? code : null);
  await db.runAsync(
    'UPDATE items SET archived = 0, deleted_at = NULL, barcode = ?, pack_barcode = ?, del_barcode = NULL, del_pack_barcode = NULL WHERE id = ?',
    [await free(it.del_barcode), await free(it.del_pack_barcode), id]);
}

/** Items deleted more than 30 days ago lose their photos for good. Returns the photo files to remove. */
export async function purgeDeleted(db: Db, now = Date.now()) {
  const old = await db.getAllAsync<{ id: number; photo: string | null; thumb: string | null }>(
    'SELECT id, photo, thumb FROM items WHERE archived = 1 AND deleted_at IS NOT NULL AND deleted_at < ?', [now - DELETED_DAYS * 86400000]);
  for (const o of old) {
    await db.runAsync('UPDATE items SET deleted_at = NULL, del_barcode = NULL, del_pack_barcode = NULL, photo = NULL, thumb = NULL WHERE id = ?', [o.id]);
  }
  return old.flatMap((o) => [o.photo, o.thumb]).filter((n): n is string => !!n);
}

export type PriceLine = { item: Item; pack: boolean; qty?: number; price?: number | null };
/** True when the quantity reaches the item's bulk quantity and no one-time price was typed. */
export const bulkApplies = (l: PriceLine) =>
  !l.pack && l.price == null && !!l.item.bulk_qty && !!l.item.bulk_price && (l.qty ?? 0) >= l.item.bulk_qty;
export const unitPrice = (l: PriceLine) =>
  l.price ?? (l.pack ? l.item.pack_price ?? 0 : bulkApplies(l) ? l.item.bulk_price! : l.item.price);
export const cartLineTotal = (l: CartLine) => l.amount ?? lineTotal(unitPrice(l), l.qty);
export const stockUsed = (l: CartLine) => (l.pack ? l.qty * (l.item.pack_size ?? 1) : l.qty);

export const lineLabel = (l: CartLine) =>
  `${qtyText(l.qty)} ${unitWord(l.item.unit, l.pack)} ${l.item.name}`;

/** Saves a cash sale, or a sale charged to a person's utang when `personId` is given. */
export async function recordSale(
  db: Db, cart: CartLine[], cash: number, now = Date.now(), personId?: number,
  opts: { skipStock?: boolean; pendingId?: number } = {},
) {
  if (!cart.length) throw new Error('The cart is empty.');
  const total = cart.reduce((s, l) => s + cartLineTotal(l), 0);
  if (!personId && cash < total) throw new Error('Cash is less than the total.');
  let saleId = 0;
  await db.withExclusiveTransactionAsync(async (tx) => {
    if (personId) {
      const p = await tx.getFirstAsync('SELECT id FROM persons WHERE id = ? AND archived = 0', [personId]);
      if (!p) throw new Error('That person is not in the utang list.');
    }
    const sale = await tx.runAsync(
      'INSERT INTO sales (created_at,total,cash,kind,person_id) VALUES (?,?,?,?,?)',
      [now, total, personId ? 0 : cash, personId ? 'utang' : 'cash', personId ?? null],
    );
    saleId = sale.lastInsertRowId;
    if (opts.pendingId) {
      const done = await tx.runAsync("UPDATE pending SET status = 'done', done_at = ?, sale_id = ? WHERE id = ? AND status = 'open'", [now, saleId, opts.pendingId]);
      if (!done.changes) throw new Error('This pending order was already finished or cancelled.');
    }
    for (const l of cart) {
      const used = stockUsed(l);
      await tx.runAsync(
        `INSERT INTO sale_lines (sale_id,item_id,name,unit,pack,qty,price,cost,total,stock_used)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [saleId, l.item.id, l.item.name, l.item.unit, l.pack ? 1 : 0, l.qty, unitPrice(l),
          lineTotal(l.item.cost, used), cartLineTotal(l), used],
      );
      if (!opts.skipStock) await tx.runAsync('UPDATE items SET stock = stock - ? WHERE id = ?', [used, l.item.id]);
      if (personId) {
        await tx.runAsync(
          'INSERT INTO debt_entries (person_id,created_at,description,amount,sale_id) VALUES (?,?,?,?,?)',
          [personId, now, lineLabel(l), cartLineTotal(l), saleId],
        );
      }
    }
  });
  return saleId;
}

/** Cancels a sale and puts the stock back. Doing it twice has no extra effect. */
export async function voidSale(db: Db, saleId: number, now = Date.now()) {
  await db.withExclusiveTransactionAsync(async (tx) => {
    const paid = await tx.getFirstAsync(
      'SELECT id FROM debt_entries WHERE sale_id = ? AND voided_at IS NULL AND paid > 0', [saleId]);
    if (paid) {
      throw new Error('Part of this utang was already paid. Cancel the payment first (open the person in Utang), then cancel the sale.');
    }
    const r = await tx.runAsync('UPDATE sales SET voided_at = ? WHERE id = ? AND voided_at IS NULL', [now, saleId]);
    if (!r.changes) return;
    await tx.runAsync('UPDATE debt_entries SET voided_at = ? WHERE sale_id = ? AND voided_at IS NULL', [now, saleId]);
    await tx.runAsync(
      `UPDATE items SET stock = stock + (SELECT SUM(stock_used) FROM sale_lines WHERE sale_id = ? AND item_id = items.id)
       WHERE id IN (SELECT item_id FROM sale_lines WHERE sale_id = ?)`,
      [saleId, saleId],
    );
  });
}

export async function salesBetween(db: Db, from: number, to: number) {
  const sales = await db.getAllAsync<Sale>(
    `SELECT s.*, p.name AS person_name FROM sales s LEFT JOIN persons p ON p.id = s.person_id
     WHERE s.created_at >= ? AND s.created_at < ? ORDER BY s.created_at DESC`,
    [from, to],
  );
  const lines = await db.getAllAsync<SaleLine>(
    `SELECT l.* FROM sale_lines l JOIN sales s ON s.id = l.sale_id
     WHERE s.created_at >= ? AND s.created_at < ? ORDER BY l.id`,
    [from, to],
  );
  return sales.map((s) => ({ ...s, lines: lines.filter((l) => l.sale_id === s.id) }));
}

export async function quickItems(db: Db) {
  return db.getAllAsync<Item>('SELECT * FROM items WHERE archived = 0 AND fav = 1 ORDER BY name COLLATE NOCASE', []);
}

export const getItem = (db: Db, id: number) => db.getFirstAsync<Item>('SELECT * FROM items WHERE id = ?', [id]);

export interface StockChange { id: number; changed_at: number; delta: number; after: number; undone: number }
export const stockHistory = (db: Db, itemId: number, limit = 5) =>
  db.getAllAsync<StockChange>('SELECT id,changed_at,delta,after,undone FROM stock_log WHERE item_id = ? ORDER BY id DESC LIMIT ?', [itemId, limit]);

/** Takes back the latest stock change that is not yet undone. Sales made since then stay counted. Returns the amount taken back. */
export async function undoStockChange(db: Db, itemId: number) {
  let delta: number | null = null;
  await db.withExclusiveTransactionAsync(async (tx) => {
    const last = (await tx.getFirstAsync('SELECT id, delta FROM stock_log WHERE item_id = ? AND undone = 0 ORDER BY id DESC LIMIT 1', [itemId])) as { id: number; delta: number } | null;
    if (!last) return;
    await tx.runAsync('UPDATE items SET stock = stock - ? WHERE id = ?', [last.delta, itemId]);
    await tx.runAsync('UPDATE stock_log SET undone = 1 WHERE id = ?', [last.id]);
    delta = last.delta;
  });
  return delta as number | null;
}
