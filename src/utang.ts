import type { Db } from './db';
import { fmtDate, peso } from './format';

export interface Person {
  id: number;
  name: string;
  phone: string | null;
  limit_amount: number | null;
  created_at: number;
  archived: number;
  photo?: string | null;
  thumb?: string | null;
}
export interface PersonSummary extends Person {
  balance: number;
  oldest_unpaid: number | null;
  last_paid: number | null;
  entries: number;
}
export interface DebtEntry {
  id: number;
  person_id: number;
  created_at: number;
  description: string;
  amount: number;
  paid: number;
  sale_id: number | null;
  load_id: number | null;
}
export interface Payment {
  id: number;
  person_id: number;
  created_at: number;
  amount: number;
  note: string | null;
  photo?: string | null;
}

const SUMMARY = `
  SELECT p.*,
    COALESCE((SELECT SUM(e.amount - e.paid) FROM debt_entries e WHERE e.person_id = p.id AND e.voided_at IS NULL), 0) AS balance,
    (SELECT MIN(e.created_at) FROM debt_entries e WHERE e.person_id = p.id AND e.voided_at IS NULL AND e.amount > e.paid) AS oldest_unpaid,
    (SELECT MAX(y.created_at) FROM payments y WHERE y.person_id = p.id AND y.voided_at IS NULL) AS last_paid,
    (SELECT COUNT(*) FROM debt_entries e WHERE e.person_id = p.id AND e.voided_at IS NULL) AS entries
  FROM persons p WHERE p.archived = 0`;

export const listPersons = (db: Db) =>
  db.getAllAsync<PersonSummary>(SUMMARY + ' ORDER BY p.name COLLATE NOCASE', []);
export const getPerson = (db: Db, id: number) => db.getFirstAsync<PersonSummary>(SUMMARY + ' AND p.id = ?', [id]);

export async function savePerson(
  db: Db, input: { name: string; phone: string | null; limit_amount: number | null }, id?: number, now = Date.now(),
) {
  const name = input.name.trim().replace(/\s+/g, ' ');
  if (!name) throw new Error('Please type the name.');
  const same = await db.getFirstAsync<{ id: number }>(
    'SELECT id FROM persons WHERE archived = 0 AND name = ? COLLATE NOCASE AND id <> ?', [name, id ?? 0]);
  if (same) throw new Error(`"${name}" is already in the list. Add a last name or nickname to tell them apart.`);
  if (input.limit_amount !== null && input.limit_amount <= 0) throw new Error('The utang limit must be more than zero, or leave it empty.');
  const phone = input.phone?.trim() || null;
  if (id) {
    await db.runAsync('UPDATE persons SET name = ?, phone = ?, limit_amount = ? WHERE id = ?', [name, phone, input.limit_amount, id]);
    return id;
  }
  const r = await db.runAsync('INSERT INTO persons (name,phone,limit_amount,created_at) VALUES (?,?,?,?)',
    [name, phone, input.limit_amount, now]);
  return r.lastInsertRowId;
}

/** A person is hidden, not erased, and only when they owe nothing. History stays in reports. */
export async function removePerson(db: Db, id: number) {
  const p = await getPerson(db, id);
  if (!p) return;
  if (p.balance > 0) throw new Error('This person still owes money. Record their payment first.');
  await db.runAsync('UPDATE persons SET archived = 1 WHERE id = ?', [id]);
}

export async function addManualDebt(db: Db, personId: number, description: string, amount: number, now = Date.now()) {
  if (!description.trim()) throw new Error('Please type what it was for.');
  if (!(amount > 0)) throw new Error('The amount must be more than zero.');
  const p = await getPerson(db, personId);
  if (!p) throw new Error('That person is not in the list.');
  await db.runAsync('INSERT INTO debt_entries (person_id,created_at,description,amount) VALUES (?,?,?,?)',
    [personId, now, description.trim(), amount]);
}

/** Cancels one debt item. Not allowed once part of it has been paid. */
export async function voidEntry(db: Db, entryId: number, now = Date.now()) {
  await db.withExclusiveTransactionAsync(async (tx) => {
    const e = await tx.getFirstAsync('SELECT * FROM debt_entries WHERE id = ? AND voided_at IS NULL', [entryId]) as
      (DebtEntry & { voided_at: number | null }) | null;
    if (!e) return;
    if (e.paid > 0) throw new Error('Part of this was already paid. Cancel the payment first, then cancel this item.');
    if (e.sale_id || e.load_id) throw new Error('This came from a sale or a load. Cancel it from the sale or load list instead.');
    await tx.runAsync('UPDATE debt_entries SET voided_at = ? WHERE id = ?', [now, entryId]);
  });
}

/** Payments are applied to the oldest unpaid items first. */
export async function recordPayment(db: Db, personId: number, amount: number, note: string | null, now = Date.now(), photo: string | null = null) {
  if (!(amount > 0)) throw new Error('The payment must be more than zero.');
  let paymentId = 0;
  await db.withExclusiveTransactionAsync(async (tx) => {
    const row = await tx.getFirstAsync(
      'SELECT COALESCE(SUM(amount - paid), 0) AS balance FROM debt_entries WHERE person_id = ? AND voided_at IS NULL',
      [personId]) as { balance: number };
    if (amount > row.balance) throw new Error(`The payment is more than the balance of ${peso(row.balance)}.`);
    const r = await tx.runAsync('INSERT INTO payments (person_id,created_at,amount,note,photo) VALUES (?,?,?,?,?)',
      [personId, now, amount, note?.trim() || null, photo]);
    paymentId = r.lastInsertRowId;
    const open = await tx.getAllAsync(
      `SELECT id, amount, paid FROM debt_entries WHERE person_id = ? AND voided_at IS NULL AND paid < amount
       ORDER BY created_at, id`, [personId]) as { id: number; amount: number; paid: number }[];
    let left = amount;
    for (const e of open) {
      if (left <= 0) break;
      const part = Math.min(left, e.amount - e.paid);
      await tx.runAsync('UPDATE debt_entries SET paid = paid + ? WHERE id = ?', [part, e.id]);
      await tx.runAsync('INSERT INTO payment_allocations (payment_id,entry_id,amount) VALUES (?,?,?)', [paymentId, e.id, part]);
      left -= part;
    }
  });
  return paymentId;
}

/** Cancelling a payment puts the debt back exactly as it was. */
export async function cancelPayment(db: Db, paymentId: number, now = Date.now()) {
  await db.withExclusiveTransactionAsync(async (tx) => {
    const r = await tx.runAsync('UPDATE payments SET voided_at = ? WHERE id = ? AND voided_at IS NULL', [now, paymentId]);
    if (!r.changes) return;
    const parts = await tx.getAllAsync('SELECT entry_id, amount FROM payment_allocations WHERE payment_id = ?', [paymentId]) as
      { entry_id: number; amount: number }[];
    for (const a of parts) await tx.runAsync('UPDATE debt_entries SET paid = paid - ? WHERE id = ?', [a.amount, a.entry_id]);
    await tx.runAsync('DELETE FROM payment_allocations WHERE payment_id = ?', [paymentId]);
  });
}

export async function personHistory(db: Db, personId: number) {
  const entries = await db.getAllAsync<DebtEntry>(
    'SELECT * FROM debt_entries WHERE person_id = ? AND voided_at IS NULL ORDER BY created_at DESC, id DESC', [personId]);
  const payments = await db.getAllAsync<Payment>(
    'SELECT * FROM payments WHERE person_id = ? AND voided_at IS NULL ORDER BY created_at DESC, id DESC', [personId]);
  return { entries, payments };
}

export const totalOwed = (people: { balance: number }[]) => people.reduce((s, p) => s + p.balance, 0);

/** "needs collecting" = the oldest unpaid item is at least `days` old */
export const isOverdue = (p: PersonSummary, days: number, now: number) =>
  p.balance > 0 && p.oldest_unpaid !== null && now - p.oldest_unpaid >= days * 86400000;

export type LimitState = 'none' | 'ok' | 'near' | 'over';
export const limitState = (p: Pick<Person, 'limit_amount'> & { balance: number }, extra = 0): LimitState => {
  if (!p.limit_amount) return 'none';
  const after = p.balance + extra;
  return after > p.limit_amount ? 'over' : after >= p.limit_amount * 0.8 ? 'near' : 'ok';
};

/** Plain text to send by Messenger or SMS. */
export function statementText(p: Person, entries: DebtEntry[], payments: Payment[], now = Date.now()) {
  const rows = [
    ...entries.map((e) => ({ t: e.created_at, id: e.id, k: 0, text: e.paid >= e.amount
      ? `${fmtDate(e.created_at)}  ${e.description}  ${peso(e.amount)} (paid)`
      : `${fmtDate(e.created_at)}  ${e.description}  ${peso(e.amount)}${e.paid ? ` (${peso(e.amount - e.paid)} left)` : ''}` })),
    ...payments.map((y) => ({ t: y.created_at, id: y.id, k: 1, text: `${fmtDate(y.created_at)}  Payment  -${peso(y.amount)}` })),
  ].sort((a, b) => a.t - b.t || a.k - b.k || a.id - b.id);
  const balance = entries.reduce((s, e) => s + e.amount - e.paid, 0);
  return [`Utang of ${p.name}`, `As of ${fmtDate(now)}`, '', ...rows.map((r) => r.text), '', `Balance: ${peso(balance)}`].join('\n');
}

export interface PersonPhoto { id: number; person_id: number; label: string; photo: string; thumb: string | null; created_at: number }
export const setPersonPhoto = (db: Db, id: number, photo: string | null, thumb: string | null) =>
  db.runAsync('UPDATE persons SET photo = ?, thumb = ? WHERE id = ?', [photo, thumb, id]);
export const listPersonPhotos = (db: Db, personId: number) =>
  db.getAllAsync<PersonPhoto>('SELECT * FROM person_photos WHERE person_id = ? ORDER BY created_at, id', [personId]);
export async function addPersonPhoto(db: Db, personId: number, label: string, photo: string, thumb: string | null, now = Date.now()) {
  const r = await db.runAsync('INSERT INTO person_photos (person_id,label,photo,thumb,created_at) VALUES (?,?,?,?,?)',
    [personId, label.trim() || 'Photo', photo, thumb, now]);
  return r.lastInsertRowId;
}
export const removePersonPhoto = (db: Db, id: number) => db.runAsync('DELETE FROM person_photos WHERE id = ?', [id]);
