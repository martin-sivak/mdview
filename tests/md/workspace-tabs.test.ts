// @vitest-environment jsdom
// Two tabs share one stored workspace: a revision check keeps a tab from
// overwriting newer work, unload backups survive a dropped IndexedDB write,
// the save debounce has a ceiling, and case-only name clashes are kept apart.
// Each "tab" is a fresh import of the composable over the same mocked IndexedDB.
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

describe("two tabs", () => {
  it("a tab that loaded an older revision does not overwrite a newer one", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles([md("README.md", "v1"), md("b.md", "b")], { replace: true });
    await settle();
    const b = await newTab();
    expect(b.files.value.get("README.md")!.text).toBe("v1");
    // tab A edits and saves (B's module is a separate instance: no shared refs)
    a.updateText("README.md", "edited in A");
    await settle();
    // tab B clicks another file: before, this wrote B's old copy over A's edit
    b.current.value = "b.md";
    await settle();
    expect(b.staleTab.value).toBe(true);
    const stored = db.store.get("mdview.workspace.v1") as { files: { path: string; text: string }[] };
    expect(stored.files.find((f) => f.path === "README.md")!.text).toBe("edited in A");
    // and a stale tab's close only forgets its own copy
    await b.closeAll();
    expect(db.store.has("mdview.workspace.v1")).toBe(true);
    // A carries on saving normally
    a.updateText("README.md", "again");
    await settle();
    expect(a.staleTab.value).toBe(false);
  });
});

describe("saving", () => {
  it("steady typing still saves within 1.5 s", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles([md("README.md", "")], { replace: true });
    await settle();
    for (let i = 1; i <= 20; i++) {
      a.updateText("README.md", "x".repeat(i));
      await vi.advanceTimersByTimeAsync(100);
    }
    const stored = db.store.get("mdview.workspace.v1") as { files: { text: string }[] };
    expect(stored.files[0]!.text.length).toBeGreaterThanOrEqual(14);
  });
  it("edits backed up at unload are restored when the IndexedDB write was dropped", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles([md("README.md", "saved")], { replace: true });
    await settle();
    a.updateText("README.md", "typed just before closing");
    db.dropWrites = true; // the browser drops the write started during unload
    a.flushSave();
    await settle();
    expect(localStorage.getItem("mdview.unsaved.v1")).toContain("typed just before closing");
    db.dropWrites = false;
    const reopened = await newTab();
    expect(reopened.files.value.get("README.md")!.text).toBe("typed just before closing");
    expect(reopened.files.value.get("README.md")!.dirty).toBe(true);
    // merged edits are saved properly, and the backup goes
    await settle();
    expect((db.store.get("mdview.workspace.v1") as { files: { text: string }[] }).files[0]!.text).toBe("typed just before closing");
    expect(localStorage.getItem("mdview.unsaved.v1")).toBeNull();
  });
  it("a backup overtaken by another tab's save is ignored, and a stale tab writes none", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles([md("README.md", "base")], { replace: true });
    await settle();
    const b = await newTab();
    a.updateText("README.md", "A, unsaved");
    db.dropWrites = true;
    a.flushSave();
    await settle();
    db.dropWrites = false;
    b.updateText("README.md", "B, saved later");
    await settle();
    const reopened = await newTab();
    expect(reopened.files.value.get("README.md")!.text).toBe("B, saved later");
    // B's save made A stale: A no longer writes backups either
    a.updateText("README.md", "A again");
    localStorage.clear();
    a.flushSave();
    // (A may or may not have learned it is stale by broadcast; its next save attempt tells it)
    await settle();
    a.updateText("README.md", "A once more");
    a.flushSave();
    expect(a.staleTab.value).toBe(true);
    expect(localStorage.getItem("mdview.unsaved.v1")).toBeNull();
  });
});

describe("an older save finishing after the backup", () => {
  it("does not clear the backup of newer edits", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles([md("README.md", "base")], { replace: true });
    await settle();
    db.hold = true;
    a.updateText("README.md", "first");
    await settle(); // save of "first" starts and is slow
    expect(db.held).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(5);
    a.updateText("README.md", "second, typed just before closing");
    db.hold = false;
    db.dropWrites = true; // the save started at unload is dropped
    a.flushSave();
    db.held[0]!(); // the older save lands after the backup was written
    await vi.advanceTimersByTimeAsync(0);
    expect((db.store.get("mdview.workspace.v1") as { files: { text: string }[] }).files[0]!.text).toBe("first");
    expect(localStorage.getItem("mdview.unsaved.v1")).toContain("second");
    db.dropWrites = false;
    const reopened = await newTab();
    expect(reopened.files.value.get("README.md")!.text).toBe("second, typed just before closing");
  });
});

describe("big documents", () => {
  it("edits too big for a full backup are backed up as a patch and restored", async () => {
    vi.useFakeTimers();
    const big = "# Big\n" + "Line lorem ipsum dolor sit amet.\n".repeat(80000);
    const a = await newTab();
    await a.addFiles([md("big.md", big)], { replace: true });
    await settle();
    a.updateText("big.md", "Typed at the end " + big);
    db.dropWrites = true;
    a.flushSave();
    const raw = localStorage.getItem("mdview.unsaved.v1")!;
    expect(raw.length).toBeLessThan(2000);
    db.dropWrites = false;
    const reopened = await newTab();
    expect(reopened.files.value.get("big.md")!.text).toBe("Typed at the end " + big);
  });
});

describe("big documents, round 6", () => {
  const big = "# Big\n" + Array.from({ length: 70000 }, (_, i) => `Line ${i} lorem ipsum dolor sit amet.`).join("\n");
  it("typing at both ends, then an immediate reload, keeps all of it", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles([md("big.md", big)], { replace: true });
    await settle();
    a.updateText("big.md", "A1" + big + "Z9");
    db.dropWrites = true;
    a.flushSave();
    expect(localStorage.getItem("mdview.unsaved.v1")!.length).toBeLessThan(2000);
    db.dropWrites = false;
    expect((await newTab()).files.value.get("big.md")!.text).toBe("A1" + big + "Z9");
  });
  it("500 scattered edits, then an immediate reload, keep all of them", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles([md("big.md", big)], { replace: true });
    await settle();
    const lines = big.split("\n");
    for (let k = 0; k < 500; k++) lines[1 + Math.floor((k * (lines.length - 2)) / 500)] = "§" + lines[1 + Math.floor((k * (lines.length - 2)) / 500)];
    const edited = lines.join("\n");
    a.updateText("big.md", edited);
    db.dropWrites = true;
    a.flushSave();
    expect(localStorage.getItem("mdview.unsaved.v1")!.length).toBeLessThan(40_000);
    db.dropWrites = false;
    expect((await newTab()).files.value.get("big.md")!.text).toBe(edited);
  });
  it("undoing back to the original after a save restores the original", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles([md("big.md", big)], { replace: true });
    await settle();
    a.updateText("big.md", "EDIT " + big);
    await settle(); // saved with the edit
    a.updateText("big.md", big); // undo
    db.dropWrites = true;
    a.flushSave();
    db.dropWrites = false;
    expect((await newTab()).files.value.get("big.md")!.text).toBe(big);
  });
});

describe("a stored workspace that cannot be reopened", () => {
  it("a failed read says so, keeps the stored data, and saves again once other files are opened", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles([md("README.md", "big workspace")], { replace: true });
    await settle();
    const before = db.store.get("mdview.workspace.v1");
    db.failRead = true;
    const b = await newTab();
    expect(b.files.value.size).toBe(0);
    expect(b.storageError.value).toMatch(/could not be reopened/);
    // nothing is written over it on its own (a later reload may manage to read it)
    b.current.value = null;
    await settle();
    expect(db.store.get("mdview.workspace.v1")).toBe(before);
    // the user opens files instead: those are saved, and the notice goes
    await b.addFiles([md("new.md", "new")], { replace: true });
    await settle();
    expect((db.store.get("mdview.workspace.v1") as { files: { path: string }[] }).files[0]!.path).toBe("new.md");
    expect(b.storageError.value).toBe("");
  });
  it("a document added without replacing (a paste) after a failed read is saved and restored", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles([md("README.md", "unreadable")], { replace: true });
    await settle();
    db.failRead = true;
    const b = await newTab();
    expect(b.storageError.value).toMatch(/could not be reopened/);
    db.failRead = false;
    await b.addFiles([{ ...md("Pasted.md", "pasted text"), dirty: true }], { label: "Pasted" });
    await settle();
    const c = await newTab();
    expect([...c.files.value.keys()]).toEqual(["Pasted.md"]);
    expect(c.files.value.get("Pasted.md")!.text).toBe("pasted text");
  });
  it("a write that never finished is reported on reopening", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles([md("README.md", "v1")], { replace: true });
    await settle();
    db.dropWrites = true; // e.g. the tab closed during a long write
    await a.addFiles([md("huge.md", "v2")], { replace: true });
    await settle();
    db.dropWrites = false;
    const b = await newTab();
    expect(b.files.value.get("README.md")!.text).toBe("v1");
    expect(b.storageError.value).toMatch(/not saved completely/);
    // after a good save the marker is gone: the next tab opens quietly
    b.updateText("README.md", "v3");
    await settle();
    expect((await newTab()).storageError.value).toBe("");
  });
});

describe("case-only clashes", () => {
  it("adds readme.md next to README.md as 'readme (2).md' and folders likewise", async () => {
    const a = await newTab();
    await a.addFiles([md("README.md", "1"), md("x/a.md", "a")], { replace: true });
    const r = await a.addFiles([md("readme.md", "2"), md("X/A.md", "b")]);
    expect(r && r.paths).toEqual(["readme (2).md", "X/A (2).md"]);
    const zipped = await a.fromFileList(
      [new File(["d"], "a.md")].map((f) => (Object.defineProperty(f, "webkitRelativePath", { value: "X/a.md" }), f)),
      { add: true },
    );
    expect(zipped.files[0]!.path).toBe("X (2)/a.md");
  });
});

describe("navigation is per tab", () => {
  it("switching documents in one tab never makes another stale", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles([md("README.md", "r"), md("b.md", "b"), md("c.md", "c")], { replace: true });
    await settle();
    const rev = () => (db.store.get("mdview.workspace.v1.rev") as { rev: number }).rev;
    const before = rev();
    // a fresh tab restoring, then navigating, writes no revision
    const b = await newTab();
    await settle();
    expect(rev()).toBe(before);
    for (const p of ["b.md", "c.md", "README.md", "b.md"]) {
      b.open(p);
      await settle();
    }
    expect(rev()).toBe(before);
    expect(a.staleTab.value).toBe(false);
    // the last shown document is remembered for the next fresh tab
    expect(db.store.get("mdview.workspace.v1.current")).toBe("b.md");
    // A's later edit still saves
    a.updateText("README.md", "A edits");
    await settle();
    expect((db.store.get("mdview.workspace.v1") as { files: { path: string; text: string }[] }).files.find((f) => f.path === "README.md")!.text).toBe(
      "A edits",
    );
    expect(a.staleTab.value).toBe(false);
    // B (now behind) navigating writes nothing; B editing is refused and makes B stale, not A
    b.open("c.md");
    await settle();
    b.updateText("c.md", "B edits");
    await settle();
    expect(b.staleTab.value).toBe(true);
    expect(a.staleTab.value).toBe(false);
  });
  it("a content edit in one tab still makes the other stale", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles([md("README.md", "r")], { replace: true });
    await settle();
    const b = await newTab();
    b.updateText("README.md", "B edits");
    await settle();
    a.updateText("README.md", "A edits");
    await settle();
    expect(a.staleTab.value).toBe(true);
    expect((db.store.get("mdview.workspace.v1") as { files: { text: string }[] }).files[0]!.text).toBe("B edits");
  });
});

describe("round 8: an edit the unload backup cannot hold is saved at once", () => {
  // 2.2 MB of new text: over the backup's limit, as a patch or whole
  const paste = ("P".repeat(79) + "\n").repeat(27500);
  const base = "# Doc\n" + "Line lorem ipsum dolor sit amet.\n".repeat(60000);
  it("the IndexedDB write is issued before any timer runs, and writeIssued says when", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles([md("big.md", base)], { replace: true });
    await settle();
    expect(a.writeIssued()).toBeNull();
    a.updateText("big.md", paste + base);
    const issued = a.writeIssued();
    expect(issued).not.toBeNull();
    expect(a._saveMaxWait()).toBe(400);
    // microtasks only: no timer has fired (a long render would hold them back)
    await issued;
    await Promise.resolve();
    const stored = db.store.get("mdview.workspace.v1") as { files: { text: string }[] };
    expect(stored.files[0]!.text).toBe(paste + base);
  });
  it("keys typed while that save runs do not each start a full save", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles([md("big.md", base)], { replace: true });
    await settle();
    db.hold = true;
    a.updateText("big.md", paste + base);
    await a.writeIssued();
    expect(db.held.length).toBe(1);
    a.updateText("big.md", "x" + paste + base);
    a.updateText("big.md", "xy" + paste + base);
    expect(a.writeIssued()).toBeNull();
    expect(db.held.length).toBe(1);
    db.held.shift()!();
    db.hold = false;
    await settle();
    const stored = db.store.get("mdview.workspace.v1") as { files: { text: string }[] };
    expect(stored.files[0]!.text).toBe("xy" + paste + base);
  });
  it("small edits still wait for the debounce", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles([md("a.md", "hello")], { replace: true });
    await settle();
    a.updateText("a.md", "hello!");
    expect(a.writeIssued()).toBeNull();
    await vi.advanceTimersByTimeAsync(10);
    expect((db.store.get("mdview.workspace.v1") as { files: { text: string }[] }).files[0]!.text).toBe("hello");
    await settle();
    expect((db.store.get("mdview.workspace.v1") as { files: { text: string }[] }).files[0]!.text).toBe("hello!");
  });
});

describe("round 8: undoing back to the original clears 'edited'", () => {
  it("byte-identical text is not edited; any other text is", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles([md("crlf.md", "# T\r\n\r\nline\r\n")], { replace: true });
    a.updateText("crlf.md", "# T\r\n\r\nline Z\r\n");
    expect(a.files.value.get("crlf.md")!.dirty).toBe(true);
    a.updateText("crlf.md", "# T\n\nline\n"); // same lines, other endings: still a change
    expect(a.files.value.get("crlf.md")!.dirty).toBe(true);
    a.updateText("crlf.md", "# T\r\n\r\nline\r\n");
    expect(a.files.value.get("crlf.md")!.dirty).toBe(false);
  });
  it("after a download the downloaded text is the original; after a reload too", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles([md("a.md", "one")], { replace: true });
    a.updateText("a.md", "two");
    a.markClean(["a.md"]);
    a.updateText("a.md", "three");
    expect(a.dirtyCount.value).toBe(1);
    a.updateText("a.md", "two");
    expect(a.dirtyCount.value).toBe(0);
    await settle();
    const b = await newTab();
    b.updateText("a.md", "four");
    b.updateText("a.md", "two");
    expect(b.files.value.get("a.md")!.dirty).toBe(false);
  });
  it("a document undone to its original after the edit was saved is still backed up at unload", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles([md("a.md", "original")], { replace: true });
    await settle();
    a.updateText("a.md", "edited");
    await settle(); // the edit is stored
    a.updateText("a.md", "original"); // undo: no longer edited
    expect(a.files.value.get("a.md")!.dirty).toBe(false);
    db.dropWrites = true;
    a.flushSave();
    db.dropWrites = false;
    expect((await newTab()).files.value.get("a.md")!.text).toBe("original");
  });
});

describe("round 9: the unload backup belongs to one stored workspace", () => {
  const A = () => [md("README.md", "A readme"), md("a2.md", "a2"), md("a3.md", "a3")];
  const B = () => [md("README.md", "B readme"), md("data.md", "B data")];
  it("a replace whose save was dropped reopens the old workspace intact, with the notice", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles(A(), { replace: true, label: "nested" });
    await settle();
    db.dropWrites = true; // the replacing write is still running when the page unloads
    await a.addFiles(B(), { replace: true, label: "bwork" });
    a.flushSave();
    await vi.advanceTimersByTimeAsync(0); // the dropped writes reach IndexedDB
    expect(localStorage.getItem("mdview.unsaved.v1")).toBeNull();
    db.dropWrites = false;
    const b = await newTab();
    expect([...b.files.value.keys()].sort()).toEqual(["README.md", "a2.md", "a3.md"]);
    expect(b.files.value.get("README.md")!.text).toBe("A readme");
    expect(b.dirtyCount.value).toBe(0);
    expect(b.label.value).toBe("nested");
    expect(b.storageError.value).toMatch(/not saved completely/);
    // and nothing was saved over it, so the notice shows again on the next open
    await settle();
    expect((await newTab()).storageError.value).toMatch(/not saved completely/);
  });
  it("edits to the new workspace before its save lands are not applied to the old one either", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles(A(), { replace: true });
    await settle();
    db.dropWrites = true;
    await a.addFiles(B(), { replace: true });
    a.updateText("README.md", "B readme, edited");
    a.flushSave();
    await vi.advanceTimersByTimeAsync(0);
    db.dropWrites = false;
    const b = await newTab();
    expect(b.files.value.get("README.md")!.text).toBe("A readme");
    expect(b.files.value.has("data.md")).toBe(false);
  });
  it("a backup tagged with another workspace is ignored even at the same revision", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles(A(), { replace: true });
    await settle();
    const rev = (db.store.get("mdview.workspace.v1") as { rev: number }).rev;
    localStorage.setItem("mdview.unsaved.v1", JSON.stringify({ id: "other", rev, tab: "x", savedAt: Date.now(), files: { "README.md": "foreign" } }));
    expect((await newTab()).files.value.get("README.md")!.text).toBe("A readme");
  });
  it("a replace whose save completed reopens the new workspace, and its edits are backed up again", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles(A(), { replace: true });
    await settle();
    await a.addFiles(B(), { replace: true, label: "bwork" });
    await settle();
    a.updateText("README.md", "B readme, edited");
    db.dropWrites = true;
    a.flushSave();
    db.dropWrites = false;
    const b = await newTab();
    expect([...b.files.value.keys()].sort()).toEqual(["README.md", "data.md"]);
    expect(b.files.value.get("README.md")!.text).toBe("B readme, edited");
    expect(b.storageError.value).toBe("");
  });
  it("closing the tab during a long replacing save (t66): old workspace intact, with the notice", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    await a.addFiles(A(), { replace: true, label: "nested" });
    await settle();
    db.hold = true; // a 100 MB write: still running at close
    await a.addFiles([md("README.md", "Huge120"), md("big.md", "x".repeat(5000))], { replace: true });
    await settle();
    expect(db.held.length).toBe(1);
    a.flushSave(); // pagehide
    db.held = []; // the browser drops it
    db.hold = false;
    const b = await newTab();
    expect(b.label.value).toBe("nested");
    expect(b.files.value.get("README.md")!.text).toBe("A readme");
    expect(b.dirtyCount.value).toBe(0);
    expect(b.storageError.value).toMatch(/not saved completely/);
  });
});

describe("close with undo", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
  const img = () => ({ path: "img/logo.png", kind: "image" as const, blob: new Blob([PNG]), size: PNG.length });
  // a closed workspace is deleted, then saved as empty: either way no file is stored
  const storedCount = () => (db.store.get("mdview.workspace.v1") as { files: unknown[] } | undefined)?.files.length ?? 0;
  // (the mocked IndexedDB cannot clone a jsdom Blob back out: tests that reload leave the image out)
  async function opened(withImage = true) {
    const a = await newTab();
    const docs = [md("README.md", "readme"), md("b.md", "b original"), md("c.md", "c original")];
    await a.addFiles(withImage ? [...docs, img()] : docs, { replace: true, label: "proj" });
    await settle();
    a.updateText("b.md", "b edited"); // edited
    a.updateText("c.md", "c edited");
    a.updateText("c.md", "c original"); // undone back to its original: not edited
    a.open("b.md");
    await settle();
    return a;
  }
  it("close, then reload: empty, storage forgotten at once", async () => {
    vi.useFakeTimers();
    const a = await opened();
    expect(await a.closeWorkspace()).toBe(true);
    expect(a.files.value.size).toBe(0);
    expect(a.canUndoClose.value).toBe(true);
    expect(storedCount()).toBe(0);
    const b = await newTab();
    expect(b.files.value.size).toBe(0);
  });
  it("nothing open: closeWorkspace returns false and offers no undo", async () => {
    vi.useFakeTimers();
    const a = await newTab();
    expect(await a.closeWorkspace()).toBe(false);
    expect(a.canUndoClose.value).toBe(false);
    expect(await a.undoClose()).toBe(false);
  });
  it("close, undo, reload: everything back with the same edited flags and originals", async () => {
    vi.useFakeTimers();
    const a = await opened(false);
    await a.closeWorkspace();
    expect(await a.undoClose()).toBe(true);
    expect(a.canUndoClose.value).toBe(false);
    expect([...a.files.value.keys()].sort()).toEqual(["README.md", "b.md", "c.md"]);
    expect(a.label.value).toBe("proj");
    expect(a.current.value).toBe("b.md");
    expect(a.files.value.get("b.md")!.dirty).toBe(true);
    expect(a.files.value.get("c.md")!.dirty).toBe(false);
    // the originals are still known: undoing b's edit makes it unedited, editing c makes it edited
    a.updateText("b.md", "b original");
    expect(a.files.value.get("b.md")!.dirty).toBe(false);
    a.updateText("b.md", "b edited");
    a.updateText("c.md", "c again");
    expect(a.files.value.get("c.md")!.dirty).toBe(true);
    await settle();
    const b = await newTab();
    expect(b.files.value.get("b.md")!.text).toBe("b edited");
    expect(b.files.value.get("b.md")!.dirty).toBe(true);
    expect(b.files.value.get("README.md")!.dirty).toBeFalsy();
    expect(b.label.value).toBe("proj");
  });
  it("undo still works after this tab's own saves following the close have landed", async () => {
    vi.useFakeTimers();
    // as in Chrome: Web Locks run one holder at a time, so the save of the empty
    // record (requested by the close itself) lands only after closeWorkspace returned
    let tail: Promise<unknown> = Promise.resolve();
    const locks = { request: (_n: string, fn: () => Promise<unknown>) => (tail = tail.then(fn, fn)) };
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
    const a = await opened(false);
    const revNow = () => (db.store.get("mdview.workspace.v1.rev") as { rev: number }).rev;
    // IndexedDB takes real time: the close's write lands, closeWorkspace returns, and only then the empty record's
    db.hold = true;
    const closing = a.closeWorkspace();
    await vi.advanceTimersByTimeAsync(0);
    db.held.shift()!();
    expect(await closing).toBe(true);
    const r0 = revNow();
    db.hold = false;
    await vi.advanceTimersByTimeAsync(0);
    while (db.held.length) db.held.shift()!();
    await settle(2000);
    expect(revNow()).toBeGreaterThan(r0); // a newer revision, written by this tab
    expect(a.canUndoClose.value).toBe(true);
    expect(await a.undoClose()).toBe(true);
    expect(a.staleTab.value).toBe(false);
    expect(a.files.value.get("b.md")!.dirty).toBe(true);
    await settle();
    const b = await newTab();
    expect(b.files.value.get("b.md")!.text).toBe("b edited");
    expect(b.files.value.get("c.md")!.text).toBe("c original");
  });
  it("undo brings image files back with their bytes and a new display URL", async () => {
    vi.useFakeTimers();
    const a = await opened();
    expect(a.urlFor("img/logo.png")).toBeTruthy();
    await a.closeWorkspace();
    expect(a.urlFor("img/logo.png")).toBeUndefined();
    const made = vi.spyOn(URL, "createObjectURL");
    await a.undoClose();
    expect(a.files.value.get("img/logo.png")!.blob!.size).toBe(PNG.length);
    expect(a.urlFor("img/logo.png")).toBeTruthy();
    expect(made).toHaveBeenCalled();
    made.mockRestore();
  });
  it("undo after a new open is refused and the new workspace stays", async () => {
    vi.useFakeTimers();
    const a = await opened();
    await a.closeWorkspace();
    await a.addFiles([md("new.md", "new")], { label: "new" });
    expect(a.canUndoClose.value).toBe(false);
    expect(await a.undoClose()).toBe(false);
    expect([...a.files.value.keys()]).toEqual(["new.md"]);
    await settle();
    expect((await newTab()).files.value.has("new.md")).toBe(true);
  });
  it("a second close, a removal, or dropUndo retires the undo", async () => {
    vi.useFakeTimers();
    const a = await opened();
    await a.closeWorkspace();
    a.dropUndo();
    expect(await a.undoClose()).toBe(false);
    expect(a.files.value.size).toBe(0);
    await a.addFiles([md("x.md", "x"), md("y.md", "y")], { replace: true });
    await a.closeWorkspace();
    await a.closeAll();
    expect(await a.undoClose()).toBe(false);
    await a.addFiles([md("x.md", "x"), md("y.md", "y")], { replace: true });
    await a.closeWorkspace();
    expect(await a.undoClose()).toBe(true);
    a.removeFile("y.md");
    await a.closeWorkspace();
    a.updateText("x.md", "nothing to edit"); // no-op on an empty workspace
    expect(a.canUndoClose.value).toBe(true);
  });
  it("close in tab A while tab B is open: B goes stale; after another tab wrote, A's undo never writes over it", async () => {
    vi.useFakeTimers();
    await opened(false);
    const a = await newTab(); // A and B both show the workspace
    const b = await newTab();
    await a.closeWorkspace();
    expect(storedCount()).toBe(0);
    // B's next save finds the newer revision: stale, and it writes nothing back
    b.updateText("README.md", "B's edit");
    await settle();
    expect(b.staleTab.value).toBe(true);
    expect(storedCount()).toBe(0);
    // a third tab opens something new and saves it
    const c = await newTab();
    await c.addFiles([md("other.md", "other")], { replace: true });
    await settle();
    // Without the other tab's announcement (none in this harness) the undo's own
    // save finds the newer revision under the lock: it writes nothing and the
    // tab goes stale. (With it, the tab is stale first and undo is refused outright.)
    await a.undoClose();
    await settle();
    expect(a.staleTab.value).toBe(true);
    expect(await a.undoClose()).toBe(false);
    const stored = db.store.get("mdview.workspace.v1") as { files: { path: string }[] };
    expect(stored.files.map((f) => f.path)).toEqual(["other.md"]);
  });
  it("closing with a save pending (debounced or already running) brings nothing back", async () => {
    vi.useFakeTimers();
    const a = await opened();
    a.updateText("README.md", "typed just before closing");
    await a.closeWorkspace(); // the debounced save is due in 400 ms
    await settle(2000);
    expect(storedCount()).toBe(0);
    expect((await newTab()).files.value.size).toBe(0);
    // a save that had already started when the close came
    const b = await newTab();
    await b.addFiles([md("x.md", "x")], { replace: true });
    await settle();
    b.updateText("x.md", "x2");
    vi.advanceTimersByTime(400); // the save starts and is waiting for IndexedDB
    // nothing of the closed workspace is written once the close has begun, not even briefly
    const written: string[] = [];
    const set = db.store.set.bind(db.store);
    db.store.set = (k: string, v: unknown) => {
      if (k === "mdview.workspace.v1") written.push(...(v as { files: { path: string }[] }).files.map((f) => f.path));
      return set(k, v);
    };
    await b.closeWorkspace();
    await settle(2000);
    db.store.set = set;
    expect(written).toEqual([]);
    expect(storedCount()).toBe(0);
    expect(b.staleTab.value).toBe(false);
  });
});

describe("close and undo survive the tab going away (round 10)", () => {
  // as in Chrome: one lock holder at a time, so a close waits for the save that is writing
  function withLocks() {
    let tail: Promise<unknown> = Promise.resolve();
    const locks = { request: (_n: string, fn: () => Promise<unknown>) => (tail = tail.then(fn, fn)) };
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
  }
  const stored = () => db.store.get("mdview.workspace.v1") as { files: { path: string; text?: string }[] } | undefined;
  async function savedWorkspace() {
    const a = await newTab();
    await a.addFiles([md("README.md", "secret v1"), md("b.md", "b")], { replace: true, label: "private" });
    await settle();
    return a;
  }

  it("a save in flight that commits after the close, then the tab goes away: the workspace does not come back", async () => {
    vi.useFakeTimers();
    withLocks();
    const a = await savedWorkspace();
    db.hold = true;
    a.updateText("README.md", "secret v2");
    await vi.advanceTimersByTimeAsync(450); // the save has issued its put and holds the lock
    expect(db.held.length).toBe(1);
    void a.closeWorkspace(); // waits for the lock: the delete is not issued yet
    await vi.advanceTimersByTimeAsync(0);
    db.held.shift()!(); // the issued put commits...
    db.dead = true; // ...and the tab is gone before the close's delete runs
    db.hold = false;
    await vi.advanceTimersByTimeAsync(0); // (what the closing tab still tries goes nowhere)
    expect(stored()!.files.map((f) => f.text)).toContain("secret v2");
    db.dead = false;
    withLocks(); // the old tab's locks went with it
    const b = await newTab(); // the reload
    expect(b.files.value.size).toBe(0);
    expect(b.storageError.value).toBe("");
    expect(stored()).toBeUndefined(); // and the record itself is deleted
    expect(localStorage.getItem("mdview.closed.v1")).toBeNull();
    expect((await newTab()).files.value.size).toBe(0);
  });
  it("the same when localStorage refuses every write (full or blocked): the tombstone goes to IndexedDB", async () => {
    vi.useFakeTimers();
    withLocks();
    const a = await savedWorkspace();
    const refuse = vi.spyOn(Storage.prototype, "setItem").mockImplementation((k: string) => {
      if (k.startsWith("mdview.")) throw new DOMException("full", "QuotaExceededError");
    });
    db.hold = true;
    a.updateText("README.md", "secret v2");
    await vi.advanceTimersByTimeAsync(450);
    expect(db.held.length).toBe(1);
    void a.closeWorkspace();
    // until that write lands a reload could undo the close: leaving asks first
    const leave = () => {
      const e = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(leave()).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(db.closed?.size).toBe(1); // issued at once, not after the lock
    expect(leave()).toBe(false);
    db.held.shift()!();
    db.dead = true;
    db.hold = false;
    await vi.advanceTimersByTimeAsync(0);
    expect(stored()!.files.map((f) => f.text)).toContain("secret v2");
    db.dead = false;
    withLocks();
    const b = await newTab();
    expect(b.files.value.size).toBe(0);
    expect(stored()).toBeUndefined();
    expect(db.closed).toBeNull();
    // and with the close completing normally, its IndexedDB tombstone is cleaned up
    await b.addFiles([md("x.md", "x")], { replace: true });
    await settle();
    await b.closeWorkspace();
    await settle();
    expect(db.closed).toBeNull();
    refuse.mockRestore();
  });
  it("with only localStorage full, the tombstone goes to sessionStorage (it survives the reload)", async () => {
    vi.useFakeTimers();
    withLocks();
    const a = await savedWorkspace();
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
      if (this === localStorage && k.startsWith("mdview.")) throw new DOMException("full", "QuotaExceededError");
      setItem.call(this, k, v);
    });
    void a.closeWorkspace();
    db.dead = true; // gone before the delete
    await vi.advanceTimersByTimeAsync(0);
    db.dead = false;
    vi.restoreAllMocks();
    expect(sessionStorage.getItem("mdview.closed.v1")).not.toBeNull();
    withLocks();
    const b = await newTab();
    expect(b.files.value.size).toBe(0);
    expect(stored()).toBeUndefined();
    expect(sessionStorage.getItem("mdview.closed.v1")).toBeNull();
  });
  it("localStorage full, sessionStorage fine: closing the tab at once still keeps the workspace closed (round 12)", async () => {
    vi.useFakeTimers();
    withLocks();
    const a = await savedWorkspace();
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, k: string, v: string) {
      if (this === localStorage && k.startsWith("mdview.")) throw new DOMException("full", "QuotaExceededError");
      setItem.call(this, k, v);
    });
    void a.closeWorkspace();
    expect(sessionStorage.getItem("mdview.closed.v1")).not.toBeNull(); // the quick guard for a reload...
    expect(db.closed?.size).toBe(1); // ...and the one that outlives the tab
    db.dead = true; // the tab is closed before the delete
    await vi.advanceTimersByTimeAsync(0);
    db.dead = false;
    vi.restoreAllMocks();
    sessionStorage.clear(); // a new tab has its own sessionStorage
    withLocks();
    const b = await newTab();
    expect(b.files.value.size).toBe(0);
    expect(stored()).toBeUndefined();
    expect(db.closed).toBeNull(); // applied, and the database is gone
  });
  it("the tombstone database exists only after a close localStorage refused, and only until it is done (round 12)", async () => {
    vi.useFakeTimers();
    const a = await savedWorkspace(); // a visit, an open, a save
    expect(db.closed).toBeNull();
    await newTab(); // a reload
    expect(db.closed).toBeNull();
    await a.closeWorkspace(); // localStorage takes the tombstone
    await settle();
    expect(db.closed).toBeNull();
    const b = await newTab();
    await b.addFiles([md("x.md", "x")], { replace: true });
    await settle();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    const closing = b.closeWorkspace();
    expect(db.closed?.size).toBe(1);
    await closing;
    await settle();
    expect(db.closed).toBeNull(); // the close landed: its tombstone and the database are removed
  });
  it("cleaning up keeps a tombstone another tab wrote meanwhile (round 12)", async () => {
    vi.useFakeTimers();
    withLocks();
    const a = await savedWorkspace();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    void a.closeWorkspace();
    db.dead = true; // A is gone with only its IndexedDB tombstone written
    await vi.advanceTimersByTimeAsync(0);
    db.dead = false;
    // another tab's tombstone, written just after this one's restore has read them
    db.afterClosedRead = () => db.closed?.set("k2", { ids: ["someone-else"], rev: 99, tab: "t2", key: "k2" });
    withLocks();
    const b = await newTab();
    expect(b.files.value.size).toBe(0);
    expect([...(db.closed?.keys() ?? [])]).toEqual(["k2"]);
  });
  it("with localStorage refusing, another tab's newer save of the same workspace still survives", async () => {
    vi.useFakeTimers();
    withLocks();
    const a = await savedWorkspace();
    const b = await newTab();
    const refuse = vi.spyOn(Storage.prototype, "setItem").mockImplementation((k: string) => {
      if (k.startsWith("mdview.")) throw new DOMException("full", "QuotaExceededError");
    });
    void a.closeWorkspace(); // its tombstone goes into IndexedDB at once...
    db.dead = true; // ...and A is gone before its delete runs
    await vi.advanceTimersByTimeAsync(0);
    db.dead = false;
    expect(db.closed?.size).toBe(1);
    withLocks();
    b.updateText("README.md", "B kept working");
    await settle();
    expect((await newTab()).files.value.get("README.md")!.text).toBe("B kept working");
    refuse.mockRestore();
  });
  it("closed while the first big save was writing, then reloaded: empty, and no 'not saved completely' notice", async () => {
    vi.useFakeTimers();
    withLocks();
    const a = await newTab();
    db.hold = true;
    await a.addFiles([md("huge.md", "x".repeat(10000))], { replace: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(localStorage.getItem("mdview.saving.v1")).not.toBeNull();
    void a.closeWorkspace();
    await vi.advanceTimersByTimeAsync(0);
    db.dead = true; // the write never lands
    db.held = [];
    db.hold = false;
    await vi.advanceTimersByTimeAsync(0);
    db.dead = false;
    withLocks();
    const b = await newTab();
    expect(b.files.value.size).toBe(0);
    expect(b.storageError.value).toBe("");
    expect(localStorage.getItem("mdview.saving.v1")).toBeNull();
  });
  it("the same with an older complete save underneath: that one is not reopened either", async () => {
    vi.useFakeTimers();
    withLocks();
    const a = await savedWorkspace();
    db.hold = true;
    a.updateText("README.md", "secret v2");
    await vi.advanceTimersByTimeAsync(450);
    void a.closeWorkspace();
    await vi.advanceTimersByTimeAsync(0);
    db.dead = true; // neither the put nor the delete happens
    db.held = [];
    db.hold = false;
    await vi.advanceTimersByTimeAsync(0);
    db.dead = false;
    expect(stored()!.files.map((f) => f.text)).toContain("secret v1");
    withLocks();
    const b = await newTab();
    expect(b.files.value.size).toBe(0);
    expect(b.storageError.value).toBe("");
  });
  it("a newer save by another tab of the same workspace is not taken for the closed one", async () => {
    vi.useFakeTimers();
    const a = await savedWorkspace();
    const b = await newTab(); // B has the same workspace (same id)
    // A starts closing, but is gone before its delete (only the tombstone was written)
    db.dead = true;
    void a.closeWorkspace();
    await vi.advanceTimersByTimeAsync(0);
    db.dead = false;
    // B saves an edit: a newer revision, by another tab
    b.updateText("README.md", "B kept working");
    await settle();
    const c = await newTab();
    expect(c.files.value.get("README.md")!.text).toBe("B kept working");
  });
  it("undo, then an immediate reload: the workspace is there (the save starts with no debounce)", async () => {
    vi.useFakeTimers();
    const a = await savedWorkspace();
    a.updateText("b.md", "b edited");
    await settle();
    await a.closeWorkspace();
    await settle(2000);
    void a.undoClose();
    await vi.advanceTimersByTimeAsync(0); // microtasks only: no timer has run
    db.dead = true; // reloaded right away
    await vi.advanceTimersByTimeAsync(0);
    db.dead = false;
    const b = await newTab();
    expect(b.files.value.get("README.md")!.text).toBe("secret v1");
    expect(b.files.value.get("b.md")!.text).toBe("b edited");
    expect(b.files.value.get("b.md")!.dirty).toBe(true);
  });
  it("while an undo's save is still writing, leaving the page asks first", async () => {
    vi.useFakeTimers();
    const a = await savedWorkspace();
    await a.closeWorkspace();
    await settle(2000);
    const leave = () => {
      const e = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(leave()).toBe(false);
    db.hold = true;
    const undo = a.undoClose();
    await vi.advanceTimersByTimeAsync(0);
    expect(db.held.length).toBe(1);
    expect(leave()).toBe(true);
    db.held.shift()!();
    db.hold = false;
    expect(await undo).toBe(true);
    expect(leave()).toBe(false);
  });
  it("with IndexedDB unusable (window.indexedDB throws), close and undo still work in memory", async () => {
    vi.useFakeTimers();
    db.syncThrow = true;
    const a = await newTab(); // the restore fails quietly instead of throwing
    await a.addFiles([md("README.md", "in memory only"), md("b.md", "b")], { replace: true });
    await settle();
    a.updateText("b.md", "b edited");
    expect(await a.closeWorkspace()).toBe(true);
    expect(a.canUndoClose.value).toBe(true);
    expect(await a.undoClose()).toBe(true);
    expect(a.files.value.get("README.md")!.text).toBe("in memory only");
    expect(a.files.value.get("b.md")!.dirty).toBe(true);
  });
});
