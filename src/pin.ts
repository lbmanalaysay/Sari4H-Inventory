// The PIN keeps casual users out of reports and cancel buttons. It is not bank-level security.
function cyrb53(str: string) {
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}
const hash = (secret: string, salt: string) => {
  let h = salt + secret;
  for (let i = 0; i < 2000; i++) h = cyrb53(h + salt);
  return h;
};

export interface PinRecord { salt: string; hash: string; recovery: string }
export const validPin = (s: string) => /^\d{4,6}$/.test(s);

export function makePin(pin: string, rand: () => number = Math.random) {
  if (!validPin(pin)) throw new Error('The PIN must be 4 to 6 numbers.');
  const salt = Math.floor(rand() * 1e9).toString(36);
  const code = String(Math.floor(rand() * 1e8)).padStart(8, '0');
  const record: PinRecord = { salt, hash: hash(pin, salt), recovery: hash(code, salt) };
  return { record, recoveryCode: code };
}
export const checkPin = (r: PinRecord, pin: string) => hash(pin, r.salt) === r.hash;
export const checkRecovery = (r: PinRecord, code: string) => hash(code.replace(/\s/g, ''), r.salt) === r.recovery;

// Saved in the settings table so it is part of every backup.
import type { Db } from './db';
export async function loadPin(db: Db): Promise<PinRecord | null> {
  const row = await db.getFirstAsync<{ value: string }>("SELECT value FROM settings WHERE key = 'pin'", []);
  try { return row ? (JSON.parse(row.value) as PinRecord) : null; } catch { return null; }
}
export const savePin = (db: Db, r: PinRecord) =>
  db.runAsync("INSERT OR REPLACE INTO settings (key,value) VALUES ('pin', ?)", [JSON.stringify(r)]);
export const clearPin = (db: Db) => db.runAsync("DELETE FROM settings WHERE key = 'pin'", []);
