/* eslint-disable @typescript-eslint/no-var-requires */
// Test doubles for the phone's native parts. The database is real SQLite, so the app's queries really run.

jest.mock('expo-sqlite', () => {
  const React = require('react');
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
  const state: { raw: any } = { raw: new DatabaseSync(':memory:') };
  const db: any = {
    execAsync: async (q: string) => { state.raw.exec(q); },
    runAsync: async (q: string, p: any[] = []) => { const r = state.raw.prepare(q).run(...p); return { lastInsertRowId: Number(r.lastInsertRowid), changes: Number(r.changes) }; },
    getAllAsync: async (q: string, p: any[] = []) => state.raw.prepare(q).all(...p),
    getFirstAsync: async (q: string, p: any[] = []) => state.raw.prepare(q).get(...p) ?? null,
    withExclusiveTransactionAsync: async (task: (tx: any) => Promise<void>) => {
      state.raw.exec('BEGIN');
      try { await task(db); state.raw.exec('COMMIT'); } catch (e) { state.raw.exec('ROLLBACK'); throw e; }
    },
  };
  function SQLiteProvider({ children, onInit }: any) {
    const [ready, setReady] = React.useState(false);
    React.useEffect(() => { Promise.resolve(onInit(db)).then(() => setReady(true)); }, []);
    return ready ? children : null;
  }
  return { SQLiteProvider, useSQLiteContext: () => db, __db: db, __reset: () => { state.raw = new DatabaseSync(':memory:'); } };
});

jest.mock('expo-camera', () => ({ CameraView: () => null, useCameraPermissions: () => [{ granted: true }, jest.fn()] }));
jest.mock('expo-audio', () => ({ useAudioPlayer: () => ({ seekTo: async () => {}, play: () => {} }) }));
jest.mock('expo-haptics', () => ({ notificationAsync: async () => {}, NotificationFeedbackType: { Success: 'success' } }));
jest.mock('react-native-safe-area-context', () => require('react-native-safe-area-context/jest/mock').default);

jest.mock('expo-sharing', () => ({ isAvailableAsync: async () => true, shareAsync: jest.fn(async () => {}) }));

// A tiny file system in memory.
jest.mock('expo-file-system', () => {
  const files = new Map<string, Uint8Array>();
  const dirs = new Set<string>(['file:///doc', 'file:///cache']);
  const join = (parts: any[]) => parts.map((p) => (typeof p === 'string' ? p : p.uri)).join('/').replace(/([^:])\/+/g, '$1/');
  const enc = (c: any) => (typeof c === 'string' ? new TextEncoder().encode(c) : new Uint8Array(c));
  class FSFile {
    uri: string;
    constructor(...parts: any[]) { this.uri = join(parts); }
    get name() { return this.uri.split('/').pop()!; }
    get exists() { return files.has(this.uri); }
    get size() { return files.get(this.uri)?.length ?? 0; }
    create() { if (!files.has(this.uri)) files.set(this.uri, new Uint8Array(0)); }
    write(c: any) { files.set(this.uri, enc(c)); }
    writeSync(c: any) { files.set(this.uri, enc(c)); }
    delete() { files.delete(this.uri); }
    moveSync(dest: any) { files.set(dest.uri, files.get(this.uri)!); files.delete(this.uri); this.uri = dest.uri; }
    async move(dest: any) { this.moveSync(dest); }
    async arrayBuffer() { const b = files.get(this.uri); if (!b) throw new Error('missing'); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); }
    open() {
      let at = 0; const out: Uint8Array[] = []; const self = this;
      return {
        writeBytesSync(c: Uint8Array) { out.push(c.slice()); },
        async readBytes(n: number) { const b = files.get(self.uri)!; const r = b.slice(at, at + n); at += n; return r; },
        close() { if (out.length) { const all = new Uint8Array(out.reduce((s, c) => s + c.length, 0)); let o = 0; for (const c of out) { all.set(c, o); o += c.length; } files.set(self.uri, all); } },
      };
    }
    static pickFileAsync = jest.fn(async () => ({ canceled: true }));
  }
  class FSDir {
    uri: string;
    constructor(...parts: any[]) { this.uri = join(parts); }
    get exists() { return dirs.has(this.uri); }
    create() { dirs.add(this.uri); }
    delete() { dirs.delete(this.uri); for (const k of [...files.keys()]) if (k.startsWith(this.uri + '/')) files.delete(k); }
    list() { return [...files.keys()].filter((k) => k.startsWith(this.uri + '/') && !k.slice(this.uri.length + 1).includes('/')).map((k) => new FSFile(k)); }
  }
  return {
    File: FSFile, Directory: FSDir, Paths: { document: new FSDir('file:///doc'), cache: new FSDir('file:///cache') },
    FileMode: { ReadOnly: 'r', WriteOnly: 'w' }, __files: files,
  };
});

jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: async () => ({ granted: true }),
  launchCameraAsync: jest.fn(async () => ({ canceled: true })),
  launchImageLibraryAsync: jest.fn(async () => ({ canceled: true })),
}));
jest.mock('expo-image-manipulator', () => {
  const { File } = require('expo-file-system');
  return {
    SaveFormat: { JPEG: 'jpeg' },
    ImageManipulator: {
      manipulate: () => { const calls: any[] = []; const api: any = { calls, resize(o: any) { calls.push(['resize', o]); return api; }, crop(o: any) { calls.push(['crop', o]); (globalThis as any).__lastCrop = o; return api; }, async renderAsync() { return { width: 1200, height: 900, async saveAsync() { const f = new File('file:///cache', `m${Math.random()}.jpg`); f.write('JPEGDATA'); return { uri: f.uri, width: 1200, height: 900 }; } }; } }; return api; },
    },
  };
});
