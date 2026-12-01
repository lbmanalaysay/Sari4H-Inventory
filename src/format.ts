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
