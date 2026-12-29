// The tombstone database (utils/md/closedDb) against a small in-memory
// IndexedDB: it is not created by reading, holds one record per tombstone, and
// is deleted once empty, keeping any tombstone it was not asked to remove.
import { afterEach, describe, expect, it, vi } from "vitest";
import { readClosed, removeClosed, writeClosed } from "../../utils/md/closedDb";

type Rec = { key: string; [k: string]: unknown };
function fakeIndexedDB(opts: { databases?: boolean } = {}) {
  const dbs = new Map<string, Map<string, Rec>>();
  const later = (fn: () => void) => setTimeout(fn, 0);
  const request = <T>(run: () => T) => {
    const q: { result?: T; onsuccess?: () => void } = {};
    q.result = run();
    return q;
  };
  const factory = {
    created: 0,
    open(name: string) {
      const q: Record<string, unknown> & { result?: unknown } = {};
      later(() => {
        let store = dbs.get(name);
        const fresh = !store;
        if (!store) dbs.set(name, (store = new Map()));
        if (fresh) factory.created++;
        const db = {
          close() {},
          transaction() {
            const tx: { oncomplete?: () => void; onabort?: () => void; onerror?: () => void; objectStore: () => unknown } = {
              objectStore: () => ({
                put: (v: Rec, k: string) => request(() => void store!.set(k, structuredClone(v))),
                delete: (k: string) => request(() => void store!.delete(k)),
                getAll: () => request(() => [...store!.values()].map((v) => structuredClone(v))),
                count: () => request(() => store!.size),
              }),
            };
            later(() => tx.oncomplete?.());
            return tx;
          },
          createObjectStore() {},
        };
        q.result = db;
        if (fresh) (q.onupgradeneeded as (() => void) | undefined)?.();
        (q.onsuccess as () => void)();
      });
      return q;
    },
    deleteDatabase(name: string) {
      dbs.delete(name);
      return {};
    },
    databases: opts.databases === false ? undefined : async () => [...dbs.keys()].map((name) => ({ name, version: 1 })),
    has: (name: string) => dbs.has(name),
    keys: (name: string) => [...(dbs.get(name)?.keys() ?? [])],
  };
  vi.stubGlobal("indexedDB", factory);
  return factory;
}
afterEach(() => vi.unstubAllGlobals());
const NAME = "mdview-closed";

describe("the tombstone database", () => {
  it("is not created by reading, where the browser can list databases", async () => {
    const f = fakeIndexedDB();
    expect(await readClosed()).toEqual([]);
    await removeClosed(["x"]);
    expect(f.has(NAME)).toBe(false);
  });
  it("holds what was written, and goes once its last tombstone is removed", async () => {
    const f = fakeIndexedDB();
    await writeClosed([{ key: "a", ids: ["w1"], rev: 3 }]);
    await writeClosed([{ key: "b", ids: ["w2"], rev: 4 }]);
    expect((await readClosed()).map((t) => t.key).sort()).toEqual(["a", "b"]);
    await removeClosed(["a"]);
    expect(f.keys(NAME)).toEqual(["b"]); // another close's tombstone stays
    await removeClosed(["b"]);
    expect(f.has(NAME)).toBe(false);
  });
  it("without indexedDB.databases() a read opens it, and an empty one is deleted again", async () => {
    const f = fakeIndexedDB({ databases: false });
    expect(await readClosed()).toEqual([]);
    expect(f.created).toBe(1); // had to open it to look...
    expect(f.has(NAME)).toBe(false); // ...and did not leave it behind
    await writeClosed([{ key: "a" }]);
    expect((await readClosed()).map((t) => t.key)).toEqual(["a"]);
    expect(f.has(NAME)).toBe(true);
  });
  it("without IndexedDB at all: writing fails (the caller falls back), reading finds nothing", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await expect(writeClosed([{ key: "a" }])).rejects.toThrow();
    expect(await readClosed()).toEqual([]);
  });
});
