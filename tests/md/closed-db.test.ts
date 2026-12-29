// The tombstone database (utils/md/closedDb) against a small in-memory
// IndexedDB: it is not created by reading, holds one record per tombstone, and
// is deleted once empty, keeping any tombstone it was not asked to remove. And
// it never holds the app up: a connection someone else keeps open (blocking
// its delete or upgrade, so every open waits) or an open that never answers
// costs at most its timeout; a same-named database of an older build (another
// store) is upgraded.
import { afterEach, describe, expect, it, vi } from "vitest";
import { readClosed, removeClosed, writeClosed } from "../../utils/md/closedDb";

type Rec = { key: string; [k: string]: unknown };
interface FakeDb {
  version: number;
  stores: Map<string, Map<string, Rec>>;
}
function fakeIndexedDB(opts: { databases?: boolean } = {}) {
  const dbs = new Map<string, FakeDb>();
  const later = (fn: () => void) => setTimeout(fn, 0);
  const result = <T>(run: () => T) => ({ result: run() });
  // someone else's open connection: a delete or upgrade waits for it, and every open after that
  let other = false;
  let queue: (() => void)[] | null = null;
  const factory = {
    created: 0,
    hang: false,
    otherConnection(open: boolean) {
      other = open;
      if (!open) {
        const q = queue ?? [];
        queue = null;
        q.forEach((f) => f());
      }
    },
    open(name: string, version?: number) {
      const q: Record<string, unknown> & { result?: unknown } = {};
      const run = () => {
        let rec = dbs.get(name);
        const want = version ?? rec?.version ?? 1;
        const upgrade = !rec || want > rec.version;
        if (upgrade && other && rec) return void (queue ??= []).push(run); // blocked by the other connection
        if (!rec) {
          dbs.set(name, (rec = { version: want, stores: new Map() }));
          factory.created++;
        }
        const r = rec;
        const db = {
          version: r.version,
          objectStoreNames: { contains: (s: string) => r.stores.has(s) },
          close() {},
          onversionchange: null as unknown,
          createObjectStore: (s: string) => void r.stores.set(s, new Map()),
          transaction(s: string) {
            const store = r.stores.get(s);
            if (!store) throw new DOMException("no such store", "NotFoundError");
            const tx: { oncomplete?: () => void; onabort?: () => void; onerror?: () => void; objectStore: () => unknown } = {
              objectStore: () => ({
                put: (v: Rec, k: string) => result(() => void store.set(k, structuredClone(v))),
                delete: (k: string) => result(() => void store.delete(k)),
                getAll: () => result(() => [...store.values()].map((v) => structuredClone(v))),
                count: () => result(() => store.size),
              }),
            };
            later(() => tx.oncomplete?.());
            return tx;
          },
        };
        q.result = db;
        if (upgrade) {
          r.version = want;
          (q.onupgradeneeded as (() => void) | undefined)?.();
        }
        (q.onsuccess as () => void)();
      };
      later(() => {
        if (factory.hang) return;
        if (queue) queue.push(run);
        else run();
      });
      return q;
    },
    deleteDatabase(name: string) {
      const run = () => void dbs.delete(name);
      if (other || queue) (queue ??= []).push(run);
      else run();
      return {};
    },
    databases: opts.databases === false ? undefined : async () => [...dbs.keys()].map((name) => ({ name, version: 1 })),
    has: (name: string) => dbs.has(name),
    keys: (name: string) => [...(dbs.get(name)?.stores.get("t")?.keys() ?? [])],
    // a database of this name from an older build, with another store
    old(name: string) {
      dbs.set(name, { version: 1, stores: new Map([["keyval", new Map()]]) });
    },
  };
  vi.stubGlobal("indexedDB", factory);
  return factory;
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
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
  });
  it("without IndexedDB at all: writing fails (the caller falls back), reading finds nothing", async () => {
    vi.stubGlobal("indexedDB", undefined);
    await expect(writeClosed([{ key: "a" }])).rejects.toThrow();
    expect(await readClosed()).toEqual([]);
  });
  it("a delete blocked by another open connection does not stall the next calls", async () => {
    vi.useFakeTimers();
    const f = fakeIndexedDB();
    const w = writeClosed([{ key: "a" }]);
    await vi.advanceTimersByTimeAsync(10);
    await w;
    f.otherConnection(true);
    const r = removeClosed(["a"]); // empties it, so its delete is requested (and blocked)
    await vi.advanceTimersByTimeAsync(10);
    await r;
    // every open now waits behind that delete: each call gives up in time
    const read = readClosed();
    const write = writeClosed([{ key: "b" }]);
    const remove = removeClosed(["b"]);
    const writeResult = write.then(
      () => "written",
      () => "not written",
    );
    await vi.advanceTimersByTimeAsync(1600);
    expect(await read).toEqual([]);
    expect(await writeResult).toBe("not written");
    await expect(remove).resolves.toBeUndefined();
    f.otherConnection(false); // closed at last: the delete goes through
    await vi.advanceTimersByTimeAsync(10);
    expect(f.has(NAME)).toBe(false);
  });
  it("an open that never answers costs at most the timeout", async () => {
    vi.useFakeTimers();
    const f = fakeIndexedDB({ databases: false });
    f.hang = true;
    const read = readClosed();
    const write = writeClosed([{ key: "a" }]).then(
      () => "written",
      () => "not written",
    );
    await vi.advanceTimersByTimeAsync(1600);
    expect(await read).toEqual([]);
    expect(await write).toBe("not written");
  });
  it("a same-named database from an older build (another store) is upgraded and then works", async () => {
    const f = fakeIndexedDB();
    f.old(NAME);
    await writeClosed([{ key: "a", ids: ["w"], rev: 1 }]);
    expect((await readClosed()).map((t) => t.key)).toEqual(["a"]);
    await removeClosed(["a"]);
    expect(f.has(NAME)).toBe(false);
  });
});
