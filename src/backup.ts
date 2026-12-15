import { strFromU8, strToU8, Unzip, UnzipInflate, UnzipPassThrough, Zip, ZipDeflate, ZipPassThrough } from 'fflate';
import { Db, SCHEMA_VERSION } from './db';

// Parents come before the tables that point to them.
export const TABLES = ['settings', 'items', 'persons', 'sales', 'sale_lines', 'debt_entries', 'payments',
  'payment_allocations', 'wallets', 'load_tx', 'expenses', 'price_history', 'person_photos', 'pending', 'stock_log', 'purchases', 'mass_price', 'cash_count'] as const;
const FORMAT = 'tindahan-backup';

export interface BackupData {
  format: typeof FORMAT;
  schema: number;
  created: number;
  tables: Record<string, Record<string, string | number | null>[]>;
}

export async function exportData(db: Db, now = Date.now()): Promise<BackupData> {
  const tables: BackupData['tables'] = {};
  for (const t of TABLES) tables[t] = await db.getAllAsync(`SELECT * FROM ${t}`, []);
  return { format: FORMAT, schema: SCHEMA_VERSION, created: now, tables };
}

/** Names of the photo and receipt files the data points to. */
export function photoNames(data: BackupData) {
  const names = new Set<string>();
  for (const i of data.tables.items ?? []) for (const k of ['photo', 'thumb']) if (typeof i[k] === 'string') names.add(i[k] as string);
  for (const t of data.tables.load_tx ?? []) if (typeof t.receipt === 'string') names.add(t.receipt);
  for (const [table, cols] of [['persons', ['photo', 'thumb']], ['person_photos', ['photo', 'thumb']], ['payments', ['photo']]] as const) {
    for (const r of data.tables[table] ?? []) for (const k of cols) if (typeof r[k] === 'string') names.add(r[k] as string);
  }
  return [...names].filter((n) => /^[\w.-]+$/.test(n));
}

export function parseBackup(text: string): BackupData {
  let data: BackupData;
  try { data = JSON.parse(text); } catch { throw new Error('This file is not a Tindahan backup.'); }
  if (!data || data.format !== FORMAT || typeof data.tables !== 'object' || data.tables === null) throw new Error('This file is not a Tindahan backup.');
  if (!Number.isInteger(data.schema) || data.schema < 1) throw new Error('This backup file is damaged.');
  if (data.schema > SCHEMA_VERSION) throw new Error('This backup was made by a newer version of the app. Install the latest update first.');
  return data;
}

/** Replaces everything in the app with the backup. All or nothing: a bad file changes nothing. */
export async function importData(db: Db, data: BackupData) {
  const columns: Record<string, Set<string>> = {};
  for (const t of TABLES) {
    columns[t] = new Set((await db.getAllAsync<{ name: string }>(`PRAGMA table_info(${t})`, [])).map((c) => c.name));
  }
  for (const t of TABLES) {
    const rows = data.tables[t] ?? [];
    if (!Array.isArray(rows)) throw new Error('This backup file is damaged.');
    for (const row of rows) {
      if (!row || typeof row !== 'object') throw new Error('This backup file is damaged.');
      for (const v of Object.values(row)) if (v !== null && typeof v !== 'string' && typeof v !== 'number') throw new Error('This backup file is damaged.');
    }
  }
  try {
    await db.withExclusiveTransactionAsync(async (tx) => {
      for (const t of [...TABLES].reverse()) await tx.runAsync(`DELETE FROM ${t}`, []);
      for (const t of TABLES) {
        for (const row of data.tables[t] ?? []) {
          const keys = Object.keys(row).filter((k) => columns[t].has(k));
          if (!keys.length) continue;
          await tx.runAsync(`INSERT INTO ${t} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, keys.map((k) => row[k]));
        }
      }
      // Backups from older versions have no wallets; the app expects all four.
      await tx.runAsync(`INSERT OR IGNORE INTO wallets (key, balance, low_at) VALUES ('gcash', 0, 50000), ('smart', 0, 10000), ('globe', 0, 10000), ('dito', 0, 10000)`, []);
    });
  } catch (e) {
    throw new Error('The backup could not be restored, so nothing was changed. ' + (e as Error).message);
  }
}

export const backupFileName = (now: number) => {
  const d = new Date(now);
  const p = (n: number) => String(n).padStart(2, '0');
  return `tindahan-backup-${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.zip`;
};

/** Streams the backup out in pieces so many photos never have to fit in memory at once. */
export async function writeBackupZip(json: string, photos: { name: string; read(): Promise<Uint8Array> }[], write: (chunk: Uint8Array) => void) {
  let finish!: () => void, fail!: (e: unknown) => void;
  const done = new Promise<void>((res, rej) => { finish = res; fail = rej; });
  const zip = new Zip((err, chunk, final) => {
    if (err) return fail(err);
    try { write(chunk); } catch (e) { return fail(e); }
    if (final) finish();
  });
  const data = new ZipDeflate('data.json', { level: 6 });
  zip.add(data);
  data.push(strToU8(json), true);
  for (const p of photos) {
    let bytes: Uint8Array;
    try { bytes = await p.read(); } catch { continue; } // a missing photo should not stop the backup
    const f = new ZipPassThrough('photos/' + p.name);
    zip.add(f);
    f.push(bytes, true);
  }
  zip.end();
  await done;
}

export async function readBackupZip(readChunk: () => Promise<Uint8Array | null>, onFile: (name: string, bytes: Uint8Array) => void) {
  let problem: unknown = null;
  let seen = 0;
  const unzip = new Unzip((file) => {
    seen++;
    const parts: Uint8Array[] = [];
    file.ondata = (err, chunk, final) => {
      if (err) { problem = err; return; }
      parts.push(chunk);
      if (final) {
        const all = new Uint8Array(parts.reduce((n, c) => n + c.length, 0));
        let at = 0;
        for (const c of parts) { all.set(c, at); at += c.length; }
        try { onFile(file.name, all); } catch (e) { problem = e; }
      }
    };
    file.start();
  });
  unzip.register(UnzipInflate);
  unzip.register(UnzipPassThrough);
  try {
    for (let c = await readChunk(); c; c = await readChunk()) unzip.push(c);
    unzip.push(new Uint8Array(0), true);
  } catch {
    throw new Error('This file is not a Tindahan backup.');
  }
  if (problem) throw problem instanceof Error ? problem : new Error('This file is not a Tindahan backup.');
  if (!seen) throw new Error('This file is not a Tindahan backup.');
}

export const bytesToText = strFromU8;
