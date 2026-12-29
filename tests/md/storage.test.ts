// @vitest-environment jsdom
// Blocked or full browser storage: nothing may throw, the app works for the
// visit, and saving adapts. Each test imports fresh module instances.
import { afterEach, describe, expect, it, vi } from "vitest";
const db = vi.hoisted(() => ({ fail: false, store: new Map<string, unknown>() }));
vi.mock("idb-keyval", () => {
  const blocked = () => {
    const e = new Error("The user denied permission to access the database.");
    e.name = "SecurityError";
    throw e;
  };
  return {
    createStore: () => ({}),
    get: async (k: string) => (db.fail ? blocked() : db.store.get(k)),
    getMany: async (ks: string[]) => (db.fail ? blocked() : ks.map((k) => db.store.get(k))),
    set: async (k: string, v: unknown) => (db.fail ? blocked() : void db.store.set(k, v)),
    setMany: async (es: [string, unknown][]) => (db.fail ? blocked() : es.forEach(([k, v]) => db.store.set(k, v))),
    del: async (k: string) => (db.fail ? blocked() : void db.store.delete(k)),
  };
});
(URL as unknown as { createObjectURL: () => string }).createObjectURL = () => "blob:t";
(URL as unknown as { revokeObjectURL: () => void }).revokeObjectURL = () => {};
import { clashKey } from "../../utils/md/paths";
import { uniquePath } from "../../utils/md/vfs";

const realLS = Object.getOwnPropertyDescriptor(window, "localStorage")!;
function blockLocalStorage() {
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    get() {
      const e = new Error("Failed to read the 'localStorage' property from 'Window': Access is denied for this document.");
      e.name = "SecurityError";
      throw e;
    },
  });
}
afterEach(() => {
  Object.defineProperty(window, "localStorage", realLS);
  localStorage.clear();
  db.fail = false;
  db.store.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("safe localStorage", () => {
  it("never throws when even reading the property is refused, and remembers values for the visit", async () => {
    vi.resetModules();
    const s = await import("../../utils/md/storage");
    blockLocalStorage();
    expect(() => window.localStorage).toThrow();
    expect(s.hasLocalStorage()).toBe(false);
    expect(s.lsGet("x")).toBeNull();
    expect(s.lsSet("mdview.tour.done", "1")).toBe(false);
    expect(s.lsGet("mdview.tour.done")).toBe("1");
    expect(() => s.lsRemove("mdview.tour.done")).not.toThrow();
    expect(s.lsGet("mdview.tour.done")).toBeNull();
  });
  it("settings load and save with storage blocked", async () => {
    blockLocalStorage();
    vi.resetModules();
    const { useSettings } = await import("../../composables/useSettings");
    const { settings } = useSettings();
    expect(settings).toBeTruthy();
    expect(() => {
      settings.showTree = !settings.showTree;
    }).not.toThrow();
  });
});

describe("workspace with storage blocked", () => {
  it("starts empty, works for the visit, says so once and stops trying to save", async () => {
    db.fail = true;
    blockLocalStorage();
    vi.resetModules();
    const { useWorkspace } = await import("../../composables/useWorkspace");
    const ws = useWorkspace();
    await ws.restore();
    expect(ws.restored.value).toBe(true);
    expect(ws.storageError.value).toMatch(/blocking storage/);
    const r = await ws.addFiles([{ path: "a.md", kind: "md", text: "a", size: 1 }], { replace: true });
    expect(r && r.paths).toEqual(["a.md"]);
    ws.updateText("a.md", "b");
    expect(() => ws.flushSave()).not.toThrow();
    await ws.closeAll();
    expect(ws.storageError.value).toMatch(/blocking storage/);
  });
  it("a refused unload backup shortens the save wait to 400 ms", async () => {
    vi.useFakeTimers();
    vi.resetModules();
    const { useWorkspace } = await import("../../composables/useWorkspace");
    const ws = useWorkspace();
    await ws.restore();
    await ws.addFiles([{ path: "a.md", kind: "md", text: "", size: 0 }], { replace: true });
    await vi.advanceTimersByTimeAsync(450);
    expect(ws._saveMaxWait()).toBe(1500);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    ws.updateText("a.md", "x");
    ws.flushSave();
    expect(ws._saveMaxWait()).toBe(400);
    // steady typing now reaches storage within 400 ms
    await vi.advanceTimersByTimeAsync(450);
    for (let i = 1; i <= 8; i++) {
      ws.updateText("a.md", "y".repeat(i));
      await vi.advanceTimersByTimeAsync(100);
    }
    const stored = db.store.get("mdview.workspace.v1") as { files: { text: string }[] };
    expect(stored.files[0]!.text.length).toBeGreaterThanOrEqual(5);
  });
});

describe("save timing decided up front", () => {
  const stored = () => (db.store.get("mdview.workspace.v1") as { files: { text: string }[] } | undefined)?.files[0]?.text ?? "";
  async function fresh() {
    vi.useFakeTimers();
    vi.resetModules();
    const { useWorkspace } = await import("../../composables/useWorkspace");
    const ws = useWorkspace();
    await ws.restore();
    return ws;
  }
  const bigDoc = Array.from({ length: 70000 }, (_, i) => `Line ${i} lorem ipsum dolor sit amet.`).join("\n");
  const scatter = (text: string, n: number, tag: string) => {
    const lines = text.split("\n");
    for (let k = 0; k < n; k++) lines[Math.floor((k * (lines.length - 1)) / n)] += tag;
    return lines.join("\n");
  };
  it("a big document's edits at both ends keep the long wait (they fit the backup as a patch)", async () => {
    const ws = await fresh();
    await ws.addFiles([{ path: "big.md", kind: "md", text: bigDoc, size: bigDoc.length }], { replace: true });
    await vi.advanceTimersByTimeAsync(500);
    ws.updateText("big.md", "A1" + bigDoc + "Z9");
    expect(ws._saveMaxWait()).toBe(1500);
  });
  it("edits too big in bytes for the backup switch to 400 ms at once, mid-burst", async () => {
    const ws = await fresh();
    await ws.addFiles([{ path: "big.md", kind: "md", text: bigDoc, size: bigDoc.length }], { replace: true });
    await vi.advanceTimersByTimeAsync(500);
    ws.updateText("big.md", "A" + bigDoc);
    expect(ws._saveMaxWait()).toBe(1500);
    await vi.advanceTimersByTimeAsync(100);
    // e.g. 2.1 MB pasted in the middle: one span, over the backup's byte limit
    const pasted = "A" + bigDoc.slice(0, 1000) + "p".repeat(2_100_000) + bigDoc.slice(1000);
    ws.updateText("big.md", pasted);
    expect(ws._saveMaxWait()).toBe(400);
    // keys every 100 ms: the re-armed 400 ms ceiling saves (not the 1.5 s one set at the first key)
    for (let i = 0; i < 4; i++) {
      ws.updateText("big.md", "k".repeat(i + 1) + pasted);
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(stored().startsWith("kk")).toBe(true);
  });
  it("hundreds of scattered edits still fit the backup (the limit is bytes, not spans)", async () => {
    const ws = await fresh();
    await ws.addFiles([{ path: "big.md", kind: "md", text: bigDoc, size: bigDoc.length }], { replace: true });
    await vi.advanceTimersByTimeAsync(500);
    ws.updateText("big.md", scatter(bigDoc, 500, "§"));
    expect(ws._saveMaxWait()).toBe(1500);
  });
  it("a full localStorage is found at the first edit, not at unload", async () => {
    const ws = await fresh();
    await ws.addFiles([{ path: "a.md", kind: "md", text: "", size: 0 }], { replace: true });
    await vi.advanceTimersByTimeAsync(500);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("quota", "QuotaExceededError");
    });
    ws.updateText("a.md", "x");
    expect(ws._saveMaxWait()).toBe(400);
  });
  it("the ceiling is not pushed back by a burst of keys", async () => {
    const ws = await fresh();
    await ws.addFiles([{ path: "a.md", kind: "md", text: "", size: 0 }], { replace: true });
    await vi.advanceTimersByTimeAsync(500);
    expect(ws._saveMaxWait()).toBe(1500);
    // a key every 50 ms for 1.6 s: saved by the 1.5 s ceiling while keys keep coming
    for (let i = 1; i <= 32; i++) {
      ws.updateText("a.md", "k".repeat(i));
      await vi.advanceTimersByTimeAsync(50);
    }
    expect(stored().length).toBeGreaterThanOrEqual(29);
    // once typing stops, the last save also clears the probe backup
    await vi.advanceTimersByTimeAsync(500);
    expect(stored().length).toBe(32);
    expect(localStorage.getItem("mdview.unsaved.v1")).toBeNull();
  });
});

describe("name clashes as macOS and Windows disks see them", () => {
  const same = (a: string, b: string) => clashKey(a) === clashKey(b);
  it("folds case fully and ignores Unicode normal form, but keeps accents", () => {
    expect(same("ß.md", "SS.md")).toBe(true);
    expect(same("Straße", "STRASSE")).toBe(true);
    expect(same("ﬁle.md", "FILE.md")).toBe(true);
    expect(same("caf\u00e9.md", "cafe\u0301.md")).toBe(true);
    expect(same("README.md", "readme.md")).toBe(true);
    expect(same("café.md", "cafe.md")).toBe(false);
    // İ (dotted capital I) may stay apart from i: at worst a harmless rename, never a merge of distinct names
    expect(same("i.md", "j.md")).toBe(false);
  });
  it("renames the second of each pair", () => {
    for (const [a, b, want] of [
      ["ß.md", "SS.md", "SS (2).md"],
      ["caf\u00e9.md", "cafe\u0301.md", "cafe\u0301 (2).md"],
      ["ﬁle.md", "FILE.md", "FILE (2).md"],
    ] as const) {
      const taken = new Set([clashKey(a)]);
      expect(uniquePath(b, (p) => taken.has(clashKey(p)))).toBe(want);
    }
  });
  it("the workspace and its zip export keep both files of a pair", async () => {
    vi.resetModules();
    const { useWorkspace } = await import("../../composables/useWorkspace");
    const ws = useWorkspace();
    await ws.addFiles([{ path: "Straße/a.md", kind: "md", text: "1", size: 1 }], { replace: true });
    const r = await ws.addFiles([{ path: "STRASSE/a.md", kind: "md", text: "2", size: 1 }]);
    expect(r && r.paths).toEqual(["STRASSE/a (2).md"]);
    const added = await ws.fromFileList([Object.defineProperty(new File(["3"], "b.md"), "webkitRelativePath", { value: "STRASSE/b.md" })], { add: true });
    expect(added.files[0]!.path).toBe("STRASSE (2)/b.md");
  });
});
