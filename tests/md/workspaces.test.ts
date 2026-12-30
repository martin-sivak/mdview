// @vitest-environment jsdom
// Several local workspaces: each in a slot of its own, switched within a tab;
// what one workspace stores never touches another. Each "tab" is a fresh
// import of the composable over the same mocked IndexedDB.
import { afterEach, describe, expect, it, vi } from "vitest";
const db = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  dropWrites: false,
  hold: false,
  held: [] as (() => void)[],
  failRead: false,
  // the tab is gone: nothing it asks of IndexedDB happens any more
  dead: false,
  // reading window.indexedDB throws (sandboxed or opaque origin): every call throws synchronously
  syncThrow: false,
  // the tombstone database (utils/md/closedDb): null while it does not exist
  closed: null as Map<string, unknown> | null,
  afterClosedRead: null as (() => void) | null,
}));
const gate = <T>(fn: () => Promise<T>) => {
  if (db.syncThrow) throw new DOMException("The operation is insecure.", "SecurityError");
  return db.dead ? new Promise<T>(() => {}) : fn();
};
vi.mock("idb-keyval", () => ({
  get: (k: string) => gate(async () => structuredClone(db.store.get(k))),
  getMany: (ks: string[]) =>
    gate(async () => {
      if (db.failRead) throw Object.assign(new Error("Failed to read large IndexedDB value"), { name: "UnknownError" });
      return ks.map((k) => structuredClone(db.store.get(k)));
    }),
  set: (k: string, v: unknown) => gate(async () => void (db.dropWrites || db.store.set(k, v))),
  // a write the browser drops at unload never completes
  setMany: (es: [string, unknown][]) =>
    gate(() => {
      if (db.dropWrites) return new Promise(() => {});
      const write = () => es.forEach(([k, v]) => db.store.set(k, v));
      // a slow write: lands when the test releases it
      if (db.hold) return new Promise<void>((res) => db.held.push(() => (write(), res())));
      return Promise.resolve(write());
    }),
  del: (k: string) => gate(async () => void db.store.delete(k)),
  keys: () => gate(async () => [...db.store.keys()]),
}));
// like the real one: reading never creates the database, and it goes once empty
vi.mock("../../utils/md/closedDb", () => ({
  writeClosed: async (list: { key: string }[]) =>
    gate(async () => {
      db.closed ??= new Map();
      for (const t of list) db.closed.set(t.key, structuredClone(t));
    }),
  readClosed: async () =>
    gate(async () => {
      const list = db.closed ? [...db.closed.values()].map((t) => structuredClone(t)) : [];
      db.afterClosedRead?.();
      return list;
    }),
  removeClosed: async (keys: string[]) =>
    gate(async () => {
      if (!db.closed) return;
      for (const k of keys) db.closed.delete(k);
      if (db.closed.size === 0) db.closed = null;
    }),
}));
(URL as unknown as { createObjectURL: () => string }).createObjectURL = () => "blob:t";
(URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => {};

type Ws = ReturnType<typeof import("../../composables/useWorkspace").useWorkspace>;
async function newTab(): Promise<Ws> {
  vi.resetModules();
  const m = await import("../../composables/useWorkspace");
  const ws = m.useWorkspace();
  await ws.restore();
  return ws;
}
const settle = async (ms = 450) => {
  await vi.advanceTimersByTimeAsync(ms);
};
const md = (path: string, text: string) => ({ path, kind: "md" as const, text, size: text.length });

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete (navigator as { locks?: unknown }).locks; // set by a test that runs with Web Locks
  db.store.clear();
  db.dropWrites = false;
  db.hold = false;
  db.held = [];
  db.failRead = false;
  db.dead = false;
  db.syncThrow = false;
  db.closed = null;
  db.afterClosedRead = null;
  localStorage.clear();
  sessionStorage.clear();
});

/** A tab opened anew (sessionStorage is per tab: a new one starts without it) */
async function freshTab(): Promise<Ws> {
  sessionStorage.clear();
  return newTab();
}
const stored = (key: string) => db.store.get(key) as { files: { path: string; text?: string }[]; label: string; id?: string } | undefined;
const registry = () => JSON.parse(localStorage.getItem("mdview.workspaces.v1") ?? "[]") as { id: string; name: string; files: number; settings?: unknown }[];

describe("several workspaces", () => {
  it("an existing workspace is the first one, under its old keys, and is listed", async () => {
    vi.useFakeTimers();
    // stored by the build before workspaces: no list yet
    db.store.set("mdview.workspace.v1", { files: [md("README.md", "old")], current: "README.md", label: "notes", rev: 3, id: "x1" });
    db.store.set("mdview.workspace.v1.rev", { rev: 3, tab: "old" });
    const a = await freshTab();
    expect(a.slot.value).toBe("main");
    expect(a.files.value.get("README.md")!.text).toBe("old");
    expect(registry()).toMatchObject([{ id: "main", name: "notes", files: 1 }]);
    expect(a.workspaceName.value).toBe("notes");
  });

  it("opening while files are open makes a new workspace; switching back and forth keeps both", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("README.md", "A")], { label: "alpha" });
    await settle();
    a.updateText("README.md", "A edited");
    // switching saves the pending edit first
    await a.openAsWorkspace([md("README.md", "B"), md("two.md", "2")], { label: "beta" });
    const beta = a.slot.value;
    expect(beta).not.toBe("main");
    expect(a.files.value.get("README.md")!.text).toBe("B");
    await settle();
    expect(stored("mdview.workspace.v1")!.files[0]!.text).toBe("A edited");
    expect(
      stored(`mdview.ws.${beta}`)!
        .files.map((f) => f.path)
        .sort(),
    ).toEqual(["README.md", "two.md"]);
    expect(
      registry()
        .map((e) => e.name)
        .sort(),
    ).toEqual(["alpha", "beta"]);
    // A -> B -> A: nothing carried over (revisions, originals, the edited flag)
    expect(await a.switchTo("main")).toBe(true);
    expect(a.files.value.get("README.md")!.text).toBe("A edited");
    expect(a.files.value.get("README.md")!.dirty).toBe(true);
    expect(a.files.value.has("two.md")).toBe(false);
    a.updateText("README.md", "A again");
    await settle();
    expect(a.staleTab.value).toBe(false);
    expect(await a.switchTo(beta)).toBe(true);
    a.updateText("two.md", "2 edited");
    await settle();
    expect(a.staleTab.value).toBe(false);
    expect(stored(`mdview.ws.${beta}`)!.files.find((f) => f.path === "two.md")!.text).toBe("2 edited");
    expect(stored("mdview.workspace.v1")!.files[0]!.text).toBe("A again");
    // a reload stays on the workspace this tab shows
    const r = await newTab();
    expect(r.slot.value).toBe(beta);
    expect(r.files.value.get("two.md")!.text).toBe("2 edited");
  });

  it("two tabs on different workspaces never make each other stale", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("a.md", "a")], { label: "alpha" });
    await settle();
    await a.openAsWorkspace([md("b.md", "b")], { label: "beta" });
    await settle();
    const beta = a.slot.value;
    // tab B starts where A was last (beta), then goes to alpha
    const b = await freshTab();
    expect(b.slot.value).toBe(beta);
    await b.switchTo("main");
    for (let i = 0; i < 3; i++) {
      a.updateText("b.md", `b${i}`);
      await settle();
      b.updateText("a.md", `a${i}`);
      await settle();
    }
    expect(a.staleTab.value).toBe(false);
    expect(b.staleTab.value).toBe(false);
    expect(stored(`mdview.ws.${beta}`)!.files[0]!.text).toBe("b2");
    expect(stored("mdview.workspace.v1")!.files[0]!.text).toBe("a2");
  });

  it("two tabs on the same workspace still guard each other", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("a.md", "a")], { label: "alpha" });
    await settle();
    await a.openAsWorkspace([md("b.md", "b"), md("c.md", "c")], { label: "beta" });
    await settle();
    const b = await freshTab();
    a.updateText("b.md", "from A");
    await settle();
    b.current.value = "c.md";
    b.updateText("c.md", "from B");
    await settle();
    expect(b.staleTab.value).toBe(true);
    expect(stored(`mdview.ws.${a.slot.value}`)!.files.find((f) => f.path === "b.md")!.text).toBe("from A");
  });

  it("unload backups are per workspace: restoring one keeps the other's", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("a.md", "a")], { label: "alpha" });
    await settle();
    await a.openAsWorkspace([md("b.md", "b")], { label: "beta" });
    await settle();
    const beta = a.slot.value;
    // tab B on alpha with an edit caught only by its backup (the write is dropped at unload)
    const b = await freshTab();
    await b.switchTo("main");
    db.dropWrites = true;
    b.updateText("a.md", "a unsaved");
    b.flushSave();
    db.dropWrites = false;
    expect(localStorage.getItem("mdview.unsaved.v1")).toContain("a unsaved");
    // a tab opening beta must not throw alpha's backup away
    const c = await freshTab();
    expect(c.slot.value).toBe("main");
    await c.switchTo(beta);
    expect(localStorage.getItem("mdview.unsaved.v1")).toContain("a unsaved");
    await c.switchTo("main");
    expect(c.files.value.get("a.md")!.text).toBe("a unsaved");
  });

  it("a write left unfinished in one workspace is not reported in another", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("a.md", "a")], { label: "alpha" });
    await settle();
    await a.openAsWorkspace([md("b.md", "b")], { label: "beta" });
    await settle();
    // a write of alpha that never finished
    localStorage.setItem("mdview.saving.v1", JSON.stringify({ rev: 99, tab: "gone", id: "zz" }));
    const b = await freshTab();
    expect(b.storageError.value).toBe("");
    await b.switchTo("main");
    expect(b.storageError.value).toMatch(/not saved completely/);
  });

  it("delete: files and entry gone at once, the tab moves to the next workspace, and Undo brings it all back", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("a.md", "a")], { label: "alpha" });
    await settle();
    await a.openAsWorkspace([md("b.md", "b")], { label: "beta" });
    await settle();
    const beta = a.slot.value;
    a.renameWorkspace("My beta");
    a.updateText("b.md", "b edited");
    expect(await a.deleteWorkspace()).toBe(true);
    expect(stored(`mdview.ws.${beta}`)).toBeUndefined();
    expect(registry().map((e) => e.id)).toEqual(["main"]);
    expect(a.slot.value).toBe("main");
    expect(a.files.value.get("a.md")!.text).toBe("a");
    expect(a.canUndoClose.value).toBe(true);
    expect(await a.undoClose()).toBe(true);
    expect(a.slot.value).toBe(beta);
    expect(a.files.value.get("b.md")!.text).toBe("b edited");
    expect(a.workspaceName.value).toBe("My beta");
    await settle();
    expect(stored(`mdview.ws.${beta}`)!.files[0]!.text).toBe("b edited");
    // and alpha was not touched by any of it
    expect(stored("mdview.workspace.v1")!.files[0]!.text).toBe("a");
  });

  it("deleting the only workspace leaves the empty start page; a reload keeps it deleted", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("a.md", "a")], { label: "alpha" });
    await settle();
    await a.deleteWorkspace();
    expect(a.files.value.size).toBe(0);
    expect(registry()).toEqual([]);
    const b = await newTab();
    expect(b.files.value.size).toBe(0);
    expect(registry()).toEqual([]);
  });

  it("a workspace deleted in one tab makes another tab showing it stale, not a revival", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("a.md", "a")], { label: "alpha" });
    await settle();
    await a.openAsWorkspace([md("b.md", "b")], { label: "beta" });
    await settle();
    const beta = a.slot.value;
    const b = await freshTab();
    expect(b.slot.value).toBe(beta);
    await a.switchTo(beta);
    await a.deleteWorkspace();
    b.updateText("b.md", "b from B");
    await settle();
    expect(b.staleTab.value).toBe(true);
    expect(stored(`mdview.ws.${beta}`)).toBeUndefined();
  });

  it("a tombstone of one workspace is not cleared by restoring another", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("a.md", "a")], { label: "alpha" });
    await settle();
    await a.openAsWorkspace([md("b.md", "b")], { label: "beta" });
    await settle();
    const beta = a.slot.value;
    await a.switchTo("main");
    // beta's close left its tombstone (the tab went away before the delete)
    localStorage.setItem(`mdview.closed.v1:${beta}`, JSON.stringify([{ slot: beta, ids: ["nothing"], rev: 0, tab: "t", key: "k1" }]));
    const b = await freshTab();
    await b.switchTo("main");
    expect(localStorage.getItem(`mdview.closed.v1:${beta}`)).not.toBeNull();
  });

  it("the sample has a workspace of its own and opening it again returns there", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("a.md", "a")], { label: "alpha" });
    await settle();
    await a.openAsWorkspace([md("README.md", "sample")], { label: "Sample workspace", sample: true });
    await settle();
    const sample = a.slot.value;
    a.updateText("README.md", "sample edited");
    await a.switchTo("main");
    await a.openAsWorkspace([md("README.md", "sample")], { label: "Sample workspace", sample: true });
    expect(a.slot.value).toBe(sample);
    expect(a.files.value.get("README.md")!.text).toBe("sample edited");
    expect(registry().length).toBe(2);
  });

  it("an empty new workspace is not listed until something is opened in it or it is named", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("a.md", "a")], { label: "alpha" });
    await settle();
    await a.newWorkspace();
    expect(a.files.value.size).toBe(0);
    expect(registry().length).toBe(1);
    a.renameWorkspace("Thesis");
    expect(registry().length).toBe(2);
    // opening into an empty workspace fills it rather than making another
    const slot = a.slot.value;
    await a.openAsWorkspace([md("ch1.md", "1")], { label: "thesis-src" });
    expect(a.slot.value).toBe(slot);
    await settle();
    // a name given by hand is kept
    expect(a.workspaceName.value).toBe("Thesis");
  });

  it("switching away from files that cannot be stored asks first", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("a.md", "a")], { label: "alpha" });
    await settle();
    await a.openAsWorkspace([md("b.md", "b")], { label: "beta" });
    await settle();
    const b = await freshTab();
    a.updateText("b.md", "newer");
    await settle();
    b.updateText("b.md", "older");
    await settle();
    expect(b.staleTab.value).toBe(true);
    const ask = vi.fn(() => false);
    vi.stubGlobal("confirm", ask);
    expect(await b.switchTo("main")).toBe(false);
    expect(ask).toHaveBeenCalledOnce();
    expect(b.files.value.get("b.md")!.text).toBe("older");
    vi.unstubAllGlobals();
  });

  it("UI round 1: Undo always brings back the workspace just deleted, even an empty one with a name", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("b.md", "b")], { label: "bee" });
    await settle();
    await a.newWorkspace();
    a.renameWorkspace("E");
    const e = a.slot.value;
    await a.switchTo("main");
    // delete bee: the tab lands on E (empty); then delete E, the last one
    await a.deleteWorkspace();
    expect(a.slot.value).toBe(e);
    await a.deleteWorkspace();
    expect(registry()).toEqual([]);
    expect(a.canUndoClose.value).toBe(true);
    expect(await a.undoClose()).toBe(true);
    expect(a.slot.value).toBe(e);
    expect(a.workspaceName.value).toBe("E");
    expect(registry().map((x) => x.id)).toEqual([e]);
    // bee stays deleted
    expect(stored("mdview.workspace.v1")).toBeUndefined();
  });

  it("UI round 1: an empty name on a workspace not listed yet lists nothing", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("a.md", "a")], { label: "alpha" });
    await settle();
    await a.newWorkspace();
    a.renameWorkspace("   ");
    expect(registry().length).toBe(1);
  });

  it("UI round 1: a stale tab that changed nothing switches without being asked", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("a.md", "a")], { label: "alpha" });
    await settle();
    await a.openAsWorkspace([md("b.md", "b")], { label: "beta" });
    await settle();
    const b = await freshTab();
    a.updateText("b.md", "newer");
    await settle();
    expect(b.staleTab.value).toBe(true);
    const ask = vi.fn(() => false);
    vi.stubGlobal("confirm", ask);
    expect(await b.switchTo("main")).toBe(true);
    expect(ask).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("data round 1: two switches at once never show a workspace empty (nor let the next open overwrite it)", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("a.md", "AAA")], { label: "A" });
    await settle();
    const A = a.slot.value;
    await a.openAsWorkspace([md("b.md", "BBB")], { label: "B" });
    await settle();
    const B = a.slot.value;
    await a.openAsWorkspace([md("x.md", "XXX")], { label: "X" });
    await settle();
    db.hold = true;
    a.updateText("x.md", "XXX edited");
    await settle(450);
    const p1 = a.switchTo(A);
    const p2 = a.switchTo(B);
    db.hold = false;
    db.held.splice(0).forEach((f) => f());
    await settle(50);
    await Promise.all([p1, p2]);
    expect(a.slot.value).toBe(B);
    expect(a.files.value.get("b.md")?.text).toBe("BBB");
    await a.openAsWorkspace([md("new.md", "NEW")], { label: "new" });
    await settle();
    expect(stored(`mdview.ws.${B}`)!.files.map((f) => f.path)).toEqual(["b.md"]);
    expect(stored(`mdview.ws.${a.slot.value}`)!.files.map((f) => f.path)).toEqual(["new.md"]);
  });

  it("data round 1: deleting a workspace that could not be read back deletes its data", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("a.md", "A")], { label: "A" });
    await settle();
    await a.openAsWorkspace([md("big.md", "BIG")], { label: "Big" });
    await settle();
    const big = a.slot.value;
    db.failRead = true;
    const b = await newTab();
    db.failRead = false;
    expect(b.slot.value).toBe(big);
    expect(b.files.value.size).toBe(0);
    expect(await b.deleteWorkspace()).toBe(true);
    await settle();
    expect(stored(`mdview.ws.${big}`)).toBeUndefined();
    expect(registry().some((e) => e.id === big)).toBe(false);
  });

  it("data round 1: a stale tab cannot delete (the live workspace keeps its entry, name and settings)", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("a.md", "A")], { label: "A" });
    await settle();
    await a.openAsWorkspace([md("x.md", "X")], { label: "X" });
    await settle();
    const x = a.slot.value;
    a.renameWorkspace("My thesis");
    const b = await newTab();
    b.updateText("x.md", "newer in B");
    await settle();
    a.updateText("x.md", "older in A");
    await settle();
    expect(a.staleTab.value).toBe(true);
    expect(await a.deleteWorkspace()).toBe(false);
    expect(registry().find((e) => e.id === x)?.name).toBe("My thesis");
    expect(stored(`mdview.ws.${x}`)!.files[0]!.text).toBe("newer in B");
  });

  it("data round 1: Undo never writes over what another tab opened in the deleted workspace's place", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("y.md", "Y")], { label: "Y" });
    await settle();
    await a.openAsWorkspace([md("x.md", "X")], { label: "X" });
    await settle();
    const x = a.slot.value;
    await a.deleteWorkspace();
    await settle();
    const y = a.slot.value;
    sessionStorage.setItem("mdview.active.v1", x);
    const b = await newTab();
    await b.openAsWorkspace([md("bnew.md", "B NEW")], { label: "bnew" });
    await settle();
    expect(await a.undoClose()).toBe(false);
    await settle();
    expect(stored(`mdview.ws.${x}`)!.files.map((f) => f.text)).toEqual(["B NEW"]);
    // and the tab is back where it was
    expect(a.slot.value).toBe(y);
  });

  it("data round 1: opening the sample over itself asks before replacing edits", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("README.md", "sample")], { label: "Sample workspace", sample: true });
    await settle();
    a.updateText("README.md", "my edit");
    const ask = vi.fn(() => false);
    vi.stubGlobal("confirm", ask);
    expect(await a.openAsWorkspace([md("README.md", "sample")], { label: "Sample workspace", sample: true })).toBe(false);
    expect(ask).toHaveBeenCalledOnce();
    expect(a.files.value.get("README.md")!.text).toBe("my edit");
    vi.unstubAllGlobals();
  });

  it("data round 1: a tab that never switched reloads onto its own workspace", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("y.md", "Y")], { label: "Y" });
    await settle();
    const y = a.slot.value;
    await a.openAsWorkspace([md("x.md", "X")], { label: "X" });
    await settle();
    const x = a.slot.value;
    sessionStorage.clear();
    const t = await newTab();
    expect(t.slot.value).toBe(x);
    const mine = sessionStorage.getItem("mdview.active.v1");
    await a.switchTo(y);
    sessionStorage.clear();
    sessionStorage.setItem("mdview.active.v1", mine!);
    const t2 = await newTab();
    expect(t2.slot.value).toBe(x);
  });

  it("data round 1: a damaged list is rebuilt from the stored workspaces", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("a.md", "A")], { label: "alpha" });
    await settle();
    await a.openAsWorkspace([md("b.md", "B"), md("c.md", "C")], { label: "beta" });
    await settle();
    localStorage.setItem("mdview.workspaces.v1", "{damaged");
    const b = await freshTab();
    await settle();
    expect(b.workspaces.value.map((e) => e.name).sort()).toEqual(["alpha", "beta"]);
    expect(b.workspaces.value.find((e) => e.name === "beta")!.files).toBe(2);
  });

  it("data round 2: rebuilding the list finishes a delete that never finished, and does not list it again", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("a.md", "A")], { label: "alpha" });
    await settle();
    await a.openAsWorkspace([md("x.md", "X")], { label: "ex" });
    await settle();
    const x = a.slot.value;
    const id = stored(`mdview.ws.${x}`)!.id;
    const rev = (db.store.get(`mdview.ws.${x}.rev`) as { rev: number }).rev;
    // the tab went away mid-delete: out of the list, tombstone written, record still there
    localStorage.setItem("mdview.workspaces.v1", JSON.stringify(registry().filter((e) => e.id !== x)));
    localStorage.setItem(`mdview.closed.v1:${x}`, JSON.stringify([{ slot: x, ids: [id], rev, tab: "gone", key: "k1" }]));
    await a.switchTo("main");
    const b = await freshTab();
    await settle();
    expect(b.workspaces.value.some((e) => e.id === x)).toBe(false);
    expect(stored(`mdview.ws.${x}`)).toBeUndefined();
  });

  it("data round 2: typing while a switch waits for a save is saved, not reported as lost", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("a.md", "A")], { label: "alpha" });
    await settle();
    await a.openAsWorkspace([md("x.md", "X")], { label: "ex" });
    await settle();
    const x = a.slot.value;
    db.hold = true;
    a.updateText("x.md", "X 1");
    await settle(450);
    const sw = a.switchTo("main");
    a.updateText("x.md", "X 1 2");
    db.hold = false;
    db.held.splice(0).forEach((f) => f());
    const ask = vi.fn(() => false);
    vi.stubGlobal("confirm", ask);
    await settle(50);
    expect(await sw).toBe(true);
    expect(ask).not.toHaveBeenCalled();
    expect(stored(`mdview.ws.${x}`)!.files[0]!.text).toBe("X 1 2");
    vi.unstubAllGlobals();
  });

  it("UI round 3: a name given by hand survives a rebuilt list, also for the workspace the tab reloads into", async () => {
    vi.useFakeTimers();
    const a = await freshTab();
    await a.openAsWorkspace([md("a.md", "A")], { label: "alpha" });
    await settle();
    await a.openAsWorkspace([md("b.md", "B")], { label: "proj" });
    await settle();
    // renamed, and no save after it
    a.renameWorkspace("Named B");
    await settle();
    localStorage.setItem("mdview.workspaces.v1", "{damaged");
    const r = await newTab();
    await settle();
    expect(r.workspaceName.value).toBe("Named B");
    expect(r.workspaces.value.find((e) => e.name === "Named B")?.auto).toBe(false);
    expect(r.workspaces.value.find((e) => e.name === "alpha")?.auto).toBe(true);
  });
});
