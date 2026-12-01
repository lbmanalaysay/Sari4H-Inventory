import { cleanBarcode, lineTotal } from './format';

type Param = string | number | null;
export interface Db {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, params: Param[]): Promise<{ lastInsertRowId: number; changes: number }>;
  getAllAsync<T>(sql: string, params: Param[]): Promise<T[]>;
  getFirstAsync<T>(sql: string, params: Param[]): Promise<T | null>;
  withExclusiveTransactionAsync(task: (tx: any) => Promise<void>): Promise<void>;
}

export type Unit = 'pc' | 'kg';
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
}
export interface Item extends ItemInput {
  id: number;
}
export interface CartLine {
  item: Item;
  pack: boolean;
  qty: number; // thousandths
  amount: number | null; // set when the customer buys by peso amount ("20 pesos of rice")
}
export interface Sale {
  id: number;
  created_at: number;
  total: number;
  cash: number;
  voided_at: number | null;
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
const MIGRATIONS = [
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
];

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

export function searchItems(db: Db, text: string) {
  const q = text.trim();
  if (!q) return db.getAllAsync<Item>('SELECT * FROM items WHERE archived = 0 ORDER BY name COLLATE NOCASE', []);
  const like = '%' + q.replace(/[\\%_]/g, '\\$&') + '%';
  return db.getAllAsync<Item>(
    `SELECT * FROM items WHERE archived = 0 AND (name LIKE ? ESCAPE '\\' OR barcode = ? OR pack_barcode = ?)
     ORDER BY name COLLATE NOCASE`,
    [like, cleanBarcode(q), cleanBarcode(q)],
  );
}

export async function findByBarcode(db: Db, code: string) {
  const c = cleanBarcode(code);
  const item = await db.getFirstAsync<Item>(
    'SELECT * FROM items WHERE archived = 0 AND (barcode = ? OR pack_barcode = ?)',
    [c, c],
  );
  return item ? { item, pack: item.pack_barcode === c && !!item.pack_size } : null;
}

export async function saveItem(db: Db, input: ItemInput, id?: number) {
  const barcode = input.barcode ? cleanBarcode(input.barcode) || null : null;
  const packBarcode = input.pack_size && input.pack_barcode ? cleanBarcode(input.pack_barcode) || null : null;
  if (!input.name.trim()) throw new Error('Please type the item name.');
  if (barcode && barcode === packBarcode) throw new Error('Piece and pack barcodes must be different.');
  for (const code of [barcode, packBarcode]) {
    if (!code) continue;
    const other = await findByBarcode(db, code);
    if (other && other.item.id !== id) throw new Error(`Barcode ${code} is already used by "${other.item.name}".`);
  }
  const values: Param[] = [
    input.name.trim(), barcode, input.unit, input.price, input.cost, input.stock, input.low_at,
    input.pack_size, input.pack_price, packBarcode, input.photo, input.thumb,
  ];
  const cols = 'name,barcode,unit,price,cost,stock,low_at,pack_size,pack_price,pack_barcode,photo,thumb'.split(',');
  if (id) {
    await db.runAsync(`UPDATE items SET ${cols.map((c) => c + ' = ?').join(',')} WHERE id = ?`, [...values, id]);
    return id;
  }
  const r = await db.runAsync(
    `INSERT INTO items (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`,
    values,
  );
  return r.lastInsertRowId;
}

/** Items are hidden, not erased, so old sales stay intact. Their barcodes become free again. */
export async function removeItem(db: Db, id: number) {
  await db.runAsync(
    'UPDATE items SET archived = 1, barcode = NULL, pack_barcode = NULL, photo = NULL, thumb = NULL WHERE id = ?',
    [id],
  );
}

export const unitPrice = (l: Pick<CartLine, 'item' | 'pack'>) => (l.pack ? l.item.pack_price ?? 0 : l.item.price);
export const cartLineTotal = (l: CartLine) => l.amount ?? lineTotal(unitPrice(l), l.qty);
export const stockUsed = (l: CartLine) => (l.pack ? l.qty * (l.item.pack_size ?? 1) : l.qty);

export async function recordSale(db: Db, cart: CartLine[], cash: number, now = Date.now()) {
  if (!cart.length) throw new Error('The cart is empty.');
  const total = cart.reduce((s, l) => s + cartLineTotal(l), 0);
  if (cash < total) throw new Error('Cash is less than the total.');
  let saleId = 0;
  await db.withExclusiveTransactionAsync(async (tx) => {
    const sale = await tx.runAsync('INSERT INTO sales (created_at,total,cash) VALUES (?,?,?)', [now, total, cash]);
    saleId = sale.lastInsertRowId;
    for (const l of cart) {
      const used = stockUsed(l);
      await tx.runAsync(
        `INSERT INTO sale_lines (sale_id,item_id,name,unit,pack,qty,price,cost,total,stock_used)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        [saleId, l.item.id, l.item.name, l.item.unit, l.pack ? 1 : 0, l.qty, unitPrice(l),
          lineTotal(l.item.cost, used), cartLineTotal(l), used],
      );
      await tx.runAsync('UPDATE items SET stock = stock - ? WHERE id = ?', [used, l.item.id]);
    }
  });
  return saleId;
}

/** Cancels a sale and puts the stock back. Doing it twice has no extra effect. */
export async function voidSale(db: Db, saleId: number, now = Date.now()) {
  await db.withExclusiveTransactionAsync(async (tx) => {
    const r = await tx.runAsync('UPDATE sales SET voided_at = ? WHERE id = ? AND voided_at IS NULL', [now, saleId]);
    if (!r.changes) return;
    await tx.runAsync(
      `UPDATE items SET stock = stock + (SELECT SUM(stock_used) FROM sale_lines WHERE sale_id = ? AND item_id = items.id)
       WHERE id IN (SELECT item_id FROM sale_lines WHERE sale_id = ?)`,
      [saleId, saleId],
    );
  });
}

export async function salesBetween(db: Db, from: number, to: number) {
  const sales = await db.getAllAsync<Sale>(
    'SELECT * FROM sales WHERE created_at >= ? AND created_at < ? ORDER BY created_at DESC',
    [from, to],
  );
  const lines = await db.getAllAsync<SaleLine>(
    `SELECT l.* FROM sale_lines l JOIN sales s ON s.id = l.sale_id
     WHERE s.created_at >= ? AND s.created_at < ? ORDER BY l.id`,
    [from, to],
  );
  return sales.map((s) => ({ ...s, lines: lines.filter((l) => l.sale_id === s.id) }));
}
