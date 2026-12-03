import { DatabaseSync } from 'node:sqlite';
import type { Db } from '../src/db';

export function open(): Db & { raw: DatabaseSync } {
  const s = new DatabaseSync(':memory:');
  const db = {
    raw: s,
    execAsync: async (q: string) => { s.exec(q); },
    runAsync: async (q: string, p: any[]) => { const r = s.prepare(q).run(...p); return { lastInsertRowId: Number(r.lastInsertRowid), changes: Number(r.changes) }; },
    getAllAsync: async (q: string, p: any[]) => s.prepare(q).all(...p) as never,
    getFirstAsync: async (q: string, p: any[]) => (s.prepare(q).get(...p) ?? null) as never,
    withExclusiveTransactionAsync: async (task: (tx: any) => Promise<void>) => {
      s.exec('BEGIN');
      try { await task(db); s.exec('COMMIT'); } catch (e) { s.exec('ROLLBACK'); throw e; }
    },
  } as Db & { raw: DatabaseSync };
  return db;
}
