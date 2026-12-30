// Tombstones of closed workspaces, in IndexedDB, for when localStorage will
// not take them (full, or blocked). In a database of their own: in the
// workspace's store the write queued behind the big put it guards against, and
// was dropped with the page before it ran. The database exists only while a
// tombstone is in it: it is not created by merely looking (restore() asks
// indexedDB.databases() first where the browser has it) and is deleted once
// empty. Each tombstone is its own record (keyed by its close), so removing
// the ones a tab has dealt with never removes another tab's newer one.
// Plain IndexedDB: each call opens, does one transaction and closes, so no
// connection is left open to hold up the delete.
//
// This is a fallback and must never hold the app up. Another connection left
// open (an extension, a page script, an older build) blocks a delete or an
// upgrade, and every open queues behind that for as long as it stays open: each
// call gives up after TIMEOUT ms (a read finds nothing, a write is reported as
// not written, a removal leaves the tombstones; the next visit tries again).

/** The first workspace's (and every older build's) database; other workspaces pass their own name */
export const CLOSED_DB = "mdview-closed";
const STORE = "t";
const TIMEOUT = 1500;

export interface ClosedRecord {
  key: string;
}

function idb(): IDBFactory | null {
  try {
    return typeof indexedDB === "undefined" ? null : indexedDB;
  } catch {
    return null;
  }
}

/** p, or `fallback` (a rejection when it is an Error) once `ms` have passed */
function bounded<T>(p: Promise<T>, fallback: T | Error, ms = TIMEOUT): Promise<T> {
  return new Promise<T>((res, rej) => {
    const t = setTimeout(() => (fallback instanceof Error ? rej(fallback) : res(fallback)), ms);
    p.then(
      (v) => (clearTimeout(t), res(v)),
      (e) => (clearTimeout(t), rej(e)),
    );
  });
}

function request(f: IDBFactory, name: string, version?: number): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const q = version === undefined ? f.open(name) : f.open(name, version);
    q.onupgradeneeded = () => {
      const db = q.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    q.onsuccess = () => {
      const db = q.result;
      // a connection of ours must not hold up another tab's delete or upgrade
      db.onversionchange = () => db.close();
      res(db);
    };
    q.onerror = () => rej(q.error);
    // (blocked: it stays pending until the other connection closes; bounded() gives up)
  });
}

/**
 * Open it with the store in place. A database of the same name from an older
 * build has a different store: it is upgraded (one version up) to add ours.
 */
async function open(f: IDBFactory, name: string): Promise<IDBDatabase> {
  const db = await request(f, name);
  if (db.objectStoreNames.contains(STORE)) return db;
  const next = db.version + 1;
  db.close();
  return request(f, name, next);
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onabort = tx.onerror = () => rej(tx.error);
  });
}

/** Whether the database may exist: false only when the browser can say it does not */
async function mayExist(f: IDBFactory, name: string): Promise<boolean> {
  if (typeof f.databases !== "function") return true;
  try {
    return (await f.databases()).some((d) => d.name === name);
  } catch {
    return true;
  }
}

/** Delete it; a delete another connection blocks is left to finish whenever that closes */
function drop(f: IDBFactory, name: string) {
  try {
    f.deleteDatabase(name);
  } catch {
    /* nothing to do */
  }
}

/** Store tombstones (one record each); resolves once the write has landed, rejects if it did not (or not in time) */
export function writeClosed<T extends ClosedRecord>(list: T[], name = CLOSED_DB): Promise<void> {
  const run = async () => {
    const f = idb();
    if (!f) throw new Error("no IndexedDB");
    const db = await open(f, name);
    try {
      const tx = db.transaction(STORE, "readwrite");
      for (const t of list) tx.objectStore(STORE).put(t, t.key);
      await done(tx);
    } finally {
      db.close();
    }
  };
  return bounded(run(), new Error("timed out"));
}

/** The stored tombstones, or none (without creating the database when the browser can tell it is absent) */
export function readClosed<T extends ClosedRecord>(name = CLOSED_DB): Promise<T[]> {
  const run = async (): Promise<T[]> => {
    const f = idb();
    if (!f || !(await mayExist(f, name))) return [];
    const db = await open(f, name);
    let all: unknown[] = [];
    try {
      const tx = db.transaction(STORE, "readonly");
      const q = tx.objectStore(STORE).getAll();
      await done(tx);
      all = q.result;
    } finally {
      db.close();
    }
    // opened only to look (no databases() to ask) and empty: not left behind
    if (all.length === 0) drop(f, name);
    return (all as T[]).filter((t) => t && typeof t.key === "string");
  };
  return bounded(
    run().catch(() => [] as T[]),
    [] as T[],
  );
}

/**
 * Remove these tombstones; when none is left, delete the database. The count
 * is taken in the same transaction as the removal, so a tombstone written by
 * another tab before it is kept; one written in the instant between that
 * transaction and the delete request would be lost with the database.
 */
export function removeClosed(keys: string[], name = CLOSED_DB): Promise<void> {
  const run = async () => {
    const f = idb();
    if (!f || !(await mayExist(f, name))) return;
    const db = await open(f, name);
    let left = 1;
    try {
      const tx = db.transaction(STORE, "readwrite");
      const os = tx.objectStore(STORE);
      for (const k of keys) os.delete(k);
      const n = os.count();
      await done(tx);
      left = n.result;
    } finally {
      db.close();
    }
    if (left === 0) drop(f, name);
  };
  return bounded(
    run().catch(() => undefined),
    undefined,
  );
}
