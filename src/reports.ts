import type { Db, Item } from './db';
import { csvRow, fmtDate, fmtTime, isoDate, peso, periodLabel, periodRange, Period, qtyText } from './format';
import { loadBetween, loadCsvRows } from './load';

export interface SoldRow { name: string; unit: string; pack: number; qty: number; total: number }
export interface Report {
  sales: number;
  salesCount: number;
  onUtang: number;
  profit: number;
  payments: number;
  loadFees: number;
  loadCount: number;
  expenses: number;
  spent: number;
  net: number;
  items: SoldRow[];
  zeroCostSold: boolean;
}

export async function report(db: Db, from: number, to: number): Promise<Report> {
  const one = async (sql: string) => (await db.getFirstAsync<{ v: number | null }>(sql, [from, to]))?.v ?? 0;
  const sales = await one('SELECT SUM(total) AS v FROM sales WHERE voided_at IS NULL AND created_at >= ? AND created_at < ?');
  const salesCount = await one('SELECT COUNT(*) AS v FROM sales WHERE voided_at IS NULL AND created_at >= ? AND created_at < ?');
  const onUtang = await one("SELECT SUM(total) AS v FROM sales WHERE voided_at IS NULL AND kind = 'utang' AND created_at >= ? AND created_at < ?");
  const profit = await one(`SELECT SUM(l.total - l.cost) AS v FROM sale_lines l JOIN sales s ON s.id = l.sale_id
    WHERE s.voided_at IS NULL AND s.created_at >= ? AND s.created_at < ?`);
  const zero = await one(`SELECT COUNT(*) AS v FROM sale_lines l JOIN sales s ON s.id = l.sale_id
    WHERE s.voided_at IS NULL AND l.cost = 0 AND s.created_at >= ? AND s.created_at < ?`);
  const payments = await one('SELECT SUM(amount) AS v FROM payments WHERE voided_at IS NULL AND created_at >= ? AND created_at < ?');
  const loadFees = await one('SELECT SUM(fee) AS v FROM load_tx WHERE voided_at IS NULL AND created_at >= ? AND created_at < ?');
  const loadCount = await one('SELECT COUNT(*) AS v FROM load_tx WHERE voided_at IS NULL AND created_at >= ? AND created_at < ?');
  const expenses = await one('SELECT SUM(amount) AS v FROM expenses WHERE voided_at IS NULL AND created_at >= ? AND created_at < ?');
  const spent = await one('SELECT SUM(total) AS v FROM purchases WHERE voided_at IS NULL AND created_at >= ? AND created_at < ?');
  const items = await db.getAllAsync<SoldRow>(
    `SELECT MAX(l.name) AS name, l.unit AS unit, l.pack AS pack, SUM(l.qty) AS qty, SUM(l.total) AS total
     FROM sale_lines l JOIN sales s ON s.id = l.sale_id
     WHERE s.voided_at IS NULL AND s.created_at >= ? AND s.created_at < ?
     GROUP BY l.item_id, l.pack ORDER BY total DESC`, [from, to]);
  return { sales, salesCount, onUtang, profit, payments, loadFees, loadCount, expenses, spent, net: profit + loadFees - expenses, items, zeroCostSold: zero > 0 };
}

export const lowStock = (db: Db) =>
  db.getAllAsync<Item>('SELECT * FROM items WHERE archived = 0 AND stock <= low_at ORDER BY name COLLATE NOCASE', []);
/** Items that have stock and expire within `days` days (or already expired). */
export const expiring = (db: Db, days: number, now = Date.now()) =>
  db.getAllAsync<Item>(
    'SELECT * FROM items WHERE archived = 0 AND stock > 0 AND expiry IS NOT NULL AND expiry <= ? ORDER BY expiry, name COLLATE NOCASE',
    [isoDate(now + days * 86400000)]);

export interface Expense { id: number; created_at: number; amount: number; note: string }
export async function addExpense(db: Db, amount: number, note: string, now = Date.now()) {
  if (!(amount > 0)) throw new Error('The amount must be more than zero.');
  if (!note.trim()) throw new Error('Please type what it was for.');
  await db.runAsync('INSERT INTO expenses (created_at,amount,note) VALUES (?,?,?)', [now, amount, note.trim()]);
}
export const cancelExpense = (db: Db, id: number, now = Date.now()) =>
  db.runAsync('UPDATE expenses SET voided_at = ? WHERE id = ? AND voided_at IS NULL', [now, id]);
export const expensesBetween = (db: Db, from: number, to: number) =>
  db.getAllAsync<Expense>(
    'SELECT * FROM expenses WHERE voided_at IS NULL AND created_at >= ? AND created_at < ? ORDER BY created_at DESC, id DESC', [from, to]);

/** One file that opens in Excel or Google Sheets: summary, items sold, every sale line, load and GCash. */
export async function reportCsv(db: Db, period: Period, anchor: number, from: number, to: number) {
  const r = await report(db, from, to);
  const money = (c: number) => c / 100;
  const out: string[] = [
    csvRow([`Report for ${periodLabel(period, anchor)}`]),
    csvRow(['Item sales', money(r.sales)]),
    csvRow(['of which on utang', money(r.onUtang)]),
    csvRow(['Item profit', money(r.profit)]),
    csvRow(['Load and GCash fees', money(r.loadFees)]),
    csvRow(['Expenses', money(r.expenses)]),
    csvRow(['Spent on stock', money(r.spent)]),
    csvRow(['Net profit', money(r.net)]),
    csvRow(['Utang payments received', money(r.payments)]),
    '',
    csvRow(['Items sold']),
    csvRow(['Item', 'Sold as', 'Quantity', 'Total']),
    ...r.items.map((i) => csvRow([i.name, i.pack ? 'pack' : i.unit, qtyText(i.qty), money(i.total)])),
    '',
    csvRow(['Sales']),
    csvRow(['Date', 'Time', 'Sale no.', 'Type', 'Customer', 'Item', 'Sold as', 'Quantity', 'Price', 'Total', 'Status']),
  ];
  const lines = await db.getAllAsync<{
    created_at: number; sid: number; kind: string; person: string | null; name: string; unit: string; pack: number;
    qty: number; price: number; total: number; voided_at: number | null;
  }>(
    `SELECT s.created_at, s.id AS sid, s.kind, p.name AS person, l.name, l.unit, l.pack, l.qty, l.price, l.total, s.voided_at
     FROM sale_lines l JOIN sales s ON s.id = l.sale_id LEFT JOIN persons p ON p.id = s.person_id
     WHERE s.created_at >= ? AND s.created_at < ? ORDER BY s.created_at, l.id`, [from, to]);
  for (const l of lines) {
    out.push(csvRow([fmtDate(l.created_at), fmtTime(l.created_at), l.sid, l.kind === 'utang' ? 'Utang' : 'Cash', l.person, l.name,
      l.pack ? 'pack' : l.unit, qtyText(l.qty), money(l.price), money(l.total), l.voided_at ? 'Cancelled' : '']));
  }
  out.push('', csvRow(['Load and GCash']), ...loadCsvRows(await loadBetween(db, from, to)));
  return '﻿' + out.join('\r\n') + '\r\n'; // the mark at the start makes Excel read the peso sign correctly
}

export interface Series { labels: string[]; sales: number[]; profit: number[] }
/** Sales and profit for each day of a month, or each month of a year, for the line graph. */
export async function salesSeries(db: Db, period: 'month' | 'year', anchor: number): Promise<Series> {
  const [from, to] = periodRange(period, anchor);
  const start = new Date(from);
  const count = period === 'month' ? new Date(start.getFullYear(), start.getMonth() + 1, 0).getDate() : 12;
  const bucket = (t: number) => (period === 'month' ? new Date(t).getDate() - 1 : new Date(t).getMonth());
  const sales = new Array<number>(count).fill(0);
  const profit = new Array<number>(count).fill(0);
  const rows = await db.getAllAsync<{ created_at: number; total: number; profit: number }>(
    `SELECT s.created_at AS created_at, s.total AS total,
       (SELECT COALESCE(SUM(l.total - l.cost), 0) FROM sale_lines l WHERE l.sale_id = s.id) AS profit
     FROM sales s WHERE s.voided_at IS NULL AND s.created_at >= ? AND s.created_at < ?`, [from, to]);
  for (const r of rows) { const b = bucket(r.created_at); sales[b] += r.total; profit[b] += r.profit; }
  const names = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return { labels: Array.from({ length: count }, (_, i) => (period === 'month' ? String(i + 1) : names[i])), sales, profit };
}
