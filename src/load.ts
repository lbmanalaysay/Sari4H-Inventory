import type { Db } from './db';
import { csvRow, fmtDate, fmtTime, peso } from './format';

export type LoadKind = 'load' | 'cashin' | 'cashout';
export type Provider = 'smart' | 'globe' | 'dito' | 'gcash';
export const PROVIDERS: { key: Provider; label: string }[] = [
  { key: 'smart', label: 'Smart' }, { key: 'globe', label: 'Globe' }, { key: 'dito', label: 'DITO' }, { key: 'gcash', label: 'GCash' },
];
export const providerLabel = (k: string) => PROVIDERS.find((p) => p.key === k)?.label ?? k;
export const KIND_LABEL: Record<LoadKind, string> = { load: 'E-load', cashin: 'GCash cash in', cashout: 'GCash cash out' };

export interface LoadInput {
  kind: LoadKind;
  provider: Provider;
  number: string | null;
  amount: number;
  fee: number;
  ref: string | null;
  receipt: string | null;
  note: string | null;
  personId: number | null;
}
export interface LoadTx {
  id: number;
  created_at: number;
  kind: LoadKind;
  provider: Provider;
  number: string | null;
  amount: number;
  fee: number;
  ref: string | null;
  receipt: string | null;
  note: string | null;
  person_id: number | null;
  person_name?: string | null;
  wallet_delta: number;
  voided_at: number | null;
}
export interface Wallet {
  key: Provider;
  balance: number;
  low_at: number;
}

/** Which wallet a transaction uses: e-load uses the network's load wallet, GCash services use the GCash wallet. */
export const walletOf = (kind: LoadKind, provider: Provider): Provider => (kind === 'load' ? provider : 'gcash');

/**
 * Wallet change. Cash in: you send the amount from your GCash. Cash out: the customer sends you
 * the amount plus your fee. E-load: the load amount leaves the network's wallet.
 */
export const walletDelta = (kind: LoadKind, amount: number, fee: number) => (kind === 'cashout' ? amount + fee : -amount);
/** Money to handle in cash. Positive = collect from the customer. Negative = give to the customer. */
export const cashDue = (kind: LoadKind, amount: number, fee: number) => (kind === 'cashout' ? -amount : amount + fee);

export function normalizeNumber(raw: string): string | null {
  const t = raw.replace(/[\s\-()]/g, '');
  const m = /^(?:\+?63|0)(9\d{9})$/.exec(t);
  return m ? '0' + m[1] : null;
}

export interface FeeRules {
  loadMarkup: number; // centavos added to every e-load
  feeStep: number; // centavos
  feePerStep: number; // centavos charged for every step (or part of it) of GCash cash in / out
  loadPct?: number; // extra percent on e-load, in hundredths of a percent (500 = 5%)
  gcashPct?: number; // extra percent on GCash cash in / out, same units
  minBelow?: number; // centavos: amounts up to this get at least `minMargin`
  minMargin?: number; // centavos
}
/** What to charge on top: flat part + percent part, never less than the minimum margin on small amounts. Whole pesos, rounded up. */
export function suggestFee(kind: LoadKind, amount: number, r: FeeRules) {
  if (!(amount > 0)) return 0;
  const flat = kind === 'load' ? r.loadMarkup : r.feeStep > 0 ? Math.ceil(amount / r.feeStep) * r.feePerStep : 0;
  const pct = Math.ceil(((amount * ((kind === 'load' ? r.loadPct : r.gcashPct) ?? 0)) / 10000) / 100) * 100;
  let fee = flat + pct;
  if ((r.minBelow ?? 0) > 0 && amount <= r.minBelow! && (r.minMargin ?? 0) > fee) fee = r.minMargin!;
  return fee;
}
/**
 * The customer only has `budget`: the biggest whole-peso amount whose amount + margin fits in it.
 * For cash out the customer sends amount + fee, so it works the same way.
 */
export function amountForBudget(kind: LoadKind, budget: number, r: FeeRules) {
  for (let a = Math.floor(budget / 100) * 100; a >= 100; a -= 100) {
    const fee = suggestFee(kind, a, r);
    if (a + fee <= budget) return { amount: a, fee, total: a + fee };
  }
  return null;
}

export function validateLoad(i: LoadInput) {
  if (!(i.amount > 0)) throw new Error('Please type the amount.');
  if (i.fee < 0) throw new Error('The fee cannot be negative.');
  if (i.kind !== 'load' && i.provider !== 'gcash') throw new Error('Cash in and cash out are GCash only.');
  if (i.kind === 'load' && !i.number) throw new Error('Please type the mobile number.');
  if (i.number && !normalizeNumber(i.number)) throw new Error('The mobile number should look like 0917 123 4567.');
  if (i.provider === 'gcash' && !i.ref?.trim() && !i.receipt) throw new Error('For GCash, type the reference number or add the receipt screenshot.');
  if (i.kind === 'cashout' && i.personId) throw new Error('Cash out cannot be put on utang.');
}

export async function findRef(db: Db, ref: string) {
  const r = ref.trim();
  if (!r) return null;
  return db.getFirstAsync<LoadTx>(
    'SELECT * FROM load_tx WHERE ref = ? COLLATE NOCASE AND voided_at IS NULL ORDER BY id DESC', [r]);
}

export async function recordLoad(db: Db, input: LoadInput, now = Date.now()) {
  validateLoad(input);
  const number = input.number ? normalizeNumber(input.number) : null;
  const delta = walletDelta(input.kind, input.amount, input.fee);
  const wallet = walletOf(input.kind, input.provider);
  let id = 0;
  await db.withExclusiveTransactionAsync(async (tx) => {
    if (input.personId) {
      const p = await tx.getFirstAsync('SELECT id FROM persons WHERE id = ? AND archived = 0', [input.personId]);
      if (!p) throw new Error('That person is not in the utang list.');
    }
    const r = await tx.runAsync(
      `INSERT INTO load_tx (created_at,kind,provider,number,amount,fee,ref,receipt,note,person_id,wallet_delta)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [now, input.kind, input.provider, number, input.amount, input.fee, input.ref?.trim() || null, input.receipt,
        input.note?.trim() || null, input.personId, delta],
    );
    id = r.lastInsertRowId;
    await tx.runAsync('UPDATE wallets SET balance = balance + ? WHERE key = ?', [delta, wallet]);
    if (input.personId) {
      const what = input.kind === 'load'
        ? `${providerLabel(input.provider)} load ${peso(input.amount)}${number ? ' to ' + number : ''}`
        : `GCash cash in ${peso(input.amount)}`;
      await tx.runAsync(
        'INSERT INTO debt_entries (person_id,created_at,description,amount,load_id) VALUES (?,?,?,?,?)',
        [input.personId, now, what, input.amount + input.fee, id],
      );
    }
  });
  return id;
}

export async function voidLoad(db: Db, id: number, now = Date.now()) {
  await db.withExclusiveTransactionAsync(async (tx) => {
    const t = await tx.getFirstAsync('SELECT * FROM load_tx WHERE id = ? AND voided_at IS NULL', [id]) as LoadTx | null;
    if (!t) return;
    const paid = await tx.getFirstAsync('SELECT id FROM debt_entries WHERE load_id = ? AND voided_at IS NULL AND paid > 0', [id]);
    if (paid) throw new Error('Part of this utang was already paid. Cancel the payment first, then cancel this.');
    await tx.runAsync('UPDATE load_tx SET voided_at = ? WHERE id = ?', [now, id]);
    await tx.runAsync('UPDATE debt_entries SET voided_at = ? WHERE load_id = ? AND voided_at IS NULL', [now, id]);
    await tx.runAsync('UPDATE wallets SET balance = balance - ? WHERE key = ?', [t.wallet_delta, walletOf(t.kind, t.provider)]);
  });
}

export const loadBetween = (db: Db, from: number, to: number) =>
  db.getAllAsync<LoadTx>(
    `SELECT t.*, p.name AS person_name FROM load_tx t LEFT JOIN persons p ON p.id = t.person_id
     WHERE t.created_at >= ? AND t.created_at < ? ORDER BY t.created_at DESC, t.id DESC`, [from, to]);

export const getWallets = (db: Db) => db.getAllAsync<Wallet>('SELECT * FROM wallets ORDER BY rowid', []);
export async function setWallet(db: Db, key: Provider, balance: number, lowAt: number) {
  await db.runAsync('UPDATE wallets SET balance = ?, low_at = ? WHERE key = ?', [balance, lowAt, key]);
}
export const lowWallets = (w: Wallet[]) => w.filter((x) => x.balance <= x.low_at);

export function loadCsvRows(list: LoadTx[]) {
  return [
    csvRow(['Date', 'Time', 'Service', 'Network', 'Number', 'Amount', 'Fee', 'Reference', 'Utang of', 'Status']),
    ...list.map((t) => csvRow([fmtDate(t.created_at), fmtTime(t.created_at), KIND_LABEL[t.kind], providerLabel(t.provider), t.number,
      t.amount / 100, t.fee / 100, t.ref, t.person_name, t.voided_at ? 'Cancelled' : ''])),
  ];
}
