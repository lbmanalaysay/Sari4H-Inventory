// Money is stored in centavos and quantity in thousandths, so totals never drift.
export const peso = (c: number) =>
  (c < 0 ? '-' : '') + '₱' + (Math.abs(c) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
export const parseMoney = (s: string): number | null => parseScaled(s, 100);
export const parseQty = (s: string): number | null => parseScaled(s, 1000);
function parseScaled(s: string, scale: number): number | null {
  const t = s.replace(/[₱,\s]/g, '');
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(t)) return null;
  const n = Math.round(Number(t) * scale);
  return Number.isSafeInteger(n) ? n : null;
}
export const qtyText = (m: number) => String(Number((m / 1000).toFixed(3)));
export const moneyInput = (c: number) => (c % 100 ? (c / 100).toFixed(2) : String(c / 100));
/** Android may report a UPC-A code as EAN-13 with a leading zero. Treat both as the same. */
export const cleanBarcode = (s: string) => {
  const t = s.trim();
  return /^0\d{12}$/.test(t) ? t.slice(1) : t;
};
export const lineTotal = (price: number, qtyMilli: number) => Math.round((price * qtyMilli) / 1000);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const FULL_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const fmtDate = (t: number) => {
  const d = new Date(t);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;
};
export const fmtTime = (t: number) => {
  const d = new Date(t);
  const h = d.getHours() % 12 || 12;
  return `${h}:${String(d.getMinutes()).padStart(2, '0')} ${d.getHours() < 12 ? 'AM' : 'PM'}`;
};

export type Period = 'day' | 'month' | 'year';
const startOf = (p: Period, t: number, add = 0) => {
  const d = new Date(t);
  if (p === 'day') return new Date(d.getFullYear(), d.getMonth(), d.getDate() + add).getTime();
  if (p === 'month') return new Date(d.getFullYear(), d.getMonth() + add, 1).getTime();
  return new Date(d.getFullYear() + add, 0, 1).getTime();
};
/** [from, to) for the day, month or year that contains `anchor`. */
export const periodRange = (p: Period, anchor: number): [number, number] => [startOf(p, anchor), startOf(p, anchor, 1)];
export const shiftPeriod = (p: Period, anchor: number, n: number) => startOf(p, anchor, n);
export const periodLabel = (p: Period, anchor: number) => {
  const d = new Date(anchor);
  if (p === 'day') return fmtDate(anchor);
  if (p === 'month') return `${FULL_MONTHS[d.getMonth()]} ${d.getFullYear()}`;
  return String(d.getFullYear());
};
/** Label used to group history rows: a day, a month or a year. */
export const groupLabel = (p: Period, t: number) => periodLabel(p, t);
export const daysSince = (t: number, now: number) => Math.max(0, Math.floor((now - t) / 86400000));

export const csvCell = (v: string | number | null | undefined) => {
  const s = v === null || v === undefined ? '' : String(v);
  // A leading = + - @ can make a spreadsheet run the cell as a formula, so mark it as text.
  const safe = /^[=+\-@]/.test(s) && Number.isNaN(Number(s)) ? "'" + s : s;
  return /[",\n\r]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe;
};
export const csvRow = (cells: (string | number | null | undefined)[]) => cells.map(csvCell).join(',');

export const isoDate = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
export function validIsoDate(s: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const t = new Date(y, m - 1, d);
  return t.getFullYear() === y && t.getMonth() === m - 1 && t.getDate() === d;
}
export const addMonthsIso = (t: number, months: number) => {
  const d = new Date(t);
  const target = new Date(d.getFullYear(), d.getMonth() + months, 1);
  const last = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  return isoDate(new Date(target.getFullYear(), target.getMonth(), Math.min(d.getDate(), last)).getTime());
};
export const fmtIso = (s: string) => {
  const [y, m, d] = s.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
};
