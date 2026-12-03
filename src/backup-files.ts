import { Directory, File, FileMode, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { backupFileName, bytesToText, exportData, importData, parseBackup, photoNames, readBackupZip, writeBackupZip } from './backup';
import type { Db } from './db';
import { photosFolder } from './photos';

const fresh = (name: string) => {
  const f = new File(Paths.cache, name);
  if (f.exists) f.delete();
  f.create();
  return f;
};

async function share(file: File, mimeType: string, title: string) {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Sharing is not available on this phone.');
  await Sharing.shareAsync(file.uri, { mimeType, dialogTitle: title });
}

/** Builds the backup file and opens the phone's share sheet so it can be saved to Drive, sent, or stored. */
export async function makeBackup(db: Db, now = Date.now()) {
  const data = await exportData(db, now);
  const dir = photosFolder();
  const out = fresh(backupFileName(now));
  const handle = out.open(FileMode.WriteOnly);
  try {
    await writeBackupZip(
      JSON.stringify(data),
      photoNames(data).map((name) => ({
        name,
        read: async () => {
          const f = new File(dir, name);
          if (!f.exists) throw new Error('missing');
          return new Uint8Array(await f.arrayBuffer());
        },
      })),
      (chunk) => handle.writeBytesSync(chunk),
    );
  } finally {
    handle.close();
  }
  await share(out, 'application/zip', 'Save your Tindahan backup');
}

export async function shareCsv(name: string, text: string) {
  const f = fresh(name);
  f.write(text);
  await share(f, 'text/csv', 'Send or save the report');
}

const CHUNK = 256 * 1024;
async function reader(file: File) {
  try {
    const h = file.open(FileMode.ReadOnly);
    const first = await h.readBytes(CHUNK);
    let pending: Uint8Array | null = first.length ? first : null;
    return async () => {
      if (pending) { const p = pending; pending = null; return p; }
      const next = await h.readBytes(CHUNK);
      if (next.length) return next;
      h.close();
      return null;
    };
  } catch {
    // Some storage locations cannot be read in pieces; read the whole file instead.
    let all: Uint8Array | null = new Uint8Array(await file.arrayBuffer());
    return async () => { const a = all; all = null; return a && a.length ? a : null; };
  }
}

/** Returns false if the person cancelled. Throws a plain-language error if the file is bad. Nothing changes unless it all works. */
export async function restoreBackup(db: Db): Promise<boolean> {
  const picked = await File.pickFileAsync({ mimeTypes: ['application/zip', 'application/x-zip-compressed', 'application/octet-stream', '*/*'] });
  if (picked.canceled) return false;
  const staging = new Directory(Paths.cache, 'restore-photos');
  if (staging.exists) staging.delete();
  staging.create({ intermediates: true });
  try {
    let json: string | null = null;
    const staged: string[] = [];
    await readBackupZip(await reader(picked.result), (name, bytes) => {
      if (name === 'data.json') json = bytesToText(bytes);
      else if (/^photos\/[\w.-]+$/.test(name)) {
        const f = new File(staging, name.slice(7));
        f.create();
        f.write(bytes);
        staged.push(f.name);
      }
    });
    if (!json) throw new Error('This file is not a Tindahan backup.');
    const data = parseBackup(json);
    await importData(db, data);
    const dir = photosFolder();
    dir.create({ intermediates: true, idempotent: true });
    for (const name of staged) {
      const dest = new File(dir, name);
      if (dest.exists) dest.delete();
      new File(staging, name).moveSync(dest);
    }
    // Remove photos that the restored records no longer use.
    const used = new Set(photoNames(data));
    for (const f of dir.list()) if (f instanceof File && !used.has(f.name)) { try { f.delete(); } catch { /* ignore */ } }
    return true;
  } finally {
    try { if (staging.exists) staging.delete(); } catch { /* ignore */ }
  }
}
