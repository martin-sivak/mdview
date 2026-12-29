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

const NAME = "mdview-closed";
const STORE = "t";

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

function open(f: IDBFactory): Promise<IDBDatabase> {
  return new Promise((res, rej) => {
    const q = f.open(NAME, 1);
    q.onupgradeneeded = () => q.result.createObjectStore(STORE);
    q.onsuccess = () => res(q.result);
    q.onerror = () => rej(q.error);
    q.onblocked = () => rej(new Error("blocked"));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onabort = tx.onerror = () => rej(tx.error);
  });
}

/** Whether the database may exist: false only when the browser can say it does not */
async function mayExist(f: IDBFactory): Promise<boolean> {
  if (typeof f.databases !== "function") return true;
  try {
    return (await f.databases()).some((d) => d.name === NAME);
  } catch {
    return true;
  }
}

/** Store tombstones (one record each); resolves once the write has landed */
export async function writeClosed<T extends ClosedRecord>(list: T[]): Promise<void> {
  const f = idb();
  if (!f) throw new Error("no IndexedDB");
  const db = await open(f);
  try {
    const tx = db.transaction(STORE, "readwrite");
    for (const t of list) tx.objectStore(STORE).put(t, t.key);
    await done(tx);
  } finally {
    db.close();
  }
}

/** The stored tombstones, or none (without creating the database when the browser can tell it is absent) */
export async function readClosed<T extends ClosedRecord>(): Promise<T[]> {
  const f = idb();
  if (!f || !(await mayExist(f))) return [];
  const db = await open(f);
  let list: T[] = [];
  let count = 0;
  try {
    const tx = db.transaction(STORE, "readonly");
    const q = tx.objectStore(STORE).getAll();
    await done(tx);
    list = (q.result as T[]).filter((t) => t && typeof t.key === "string");
    count = (q.result as unknown[]).length;
  } finally {
    db.close();
  }
  // opened only to look (no databases() to ask) and empty: not left behind
  if (count === 0) f.deleteDatabase(NAME);
  return list;
}

/**
 * Remove these tombstones; when none is left, delete the database. The count
 * is taken in the same transaction as the removal, so a tombstone written by
 * another tab before it is kept; one written in the instant between that
 * transaction and the delete request would be lost with the database.
 */
export async function removeClosed(keys: string[]): Promise<void> {
  const f = idb();
  if (!f || !(await mayExist(f))) return;
  const db = await open(f);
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
  if (left === 0) f.deleteDatabase(NAME);
}
