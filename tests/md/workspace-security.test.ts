// @vitest-environment jsdom
// Workspace round 2: bytes decide how an image is shown (never its name or the
// type a drop claimed), .svgz, restore() racing a fresh open, removal and the
// address bar, folder renames. The tests share the module-level workspace and run in order.
import { describe, expect, it, vi } from "vitest";
const idb = vi.hoisted(() => ({ get: (async () => undefined) as () => Promise<unknown> }));
vi.mock("idb-keyval", () => ({
  get: async () => undefined,
  getMany: async (keys: string[]) => [await idb.get(), undefined].slice(0, keys.length),
  set: async () => {},
  setMany: async () => {},
  del: async () => {},
}));
import { gzipSync, strToU8, unzipSync, zipSync } from "fflate";
import { useWorkspace } from "../../composables/useWorkspace";

const made = new Map<string, Blob>();
let n = 0;
(URL as unknown as { createObjectURL: (b: Blob) => string }).createObjectURL = (b: Blob) => {
  const u = `blob:t/${++n}`;
  made.set(u, b);
  return u;
};
(URL as unknown as { revokeObjectURL: (u: string) => void }).revokeObjectURL = () => {};

const EVIL_SVG = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(2)</script><rect width="1" height="1"/></svg>';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const shown = (ws: ReturnType<typeof useWorkspace>, p: string) => {
  const u = ws.urlFor(p);
  return u ? made.get(u) : undefined;
};

describe("images are shown by their bytes", () => {
  const ws = useWorkspace();
  it("an SVG dropped on a pic.png slot is stored as PNG-typed bytes and shown only sanitised", async () => {
    await ws.addFiles([{ path: "README.md", kind: "md", text: "![p](pic.png)", size: 1 }], { replace: true });
    await ws.addImage("pic.png", new File([EVIL_SVG], "evil.svg", { type: "image/svg+xml" }));
    const f = ws.files.value.get("pic.png")!;
    expect(f.blob!.type).toBe("image/png");
    expect(await f.blob!.text()).toBe(EVIL_SVG);
    const v = shown(ws, "pic.png")!;
    expect(v.type).toBe("image/svg+xml");
    const text = await v.text();
    expect(text.startsWith("<svg")).toBe(true);
    expect(text).not.toMatch(/script|onload/);
  });
  it("the same from a zip, and HTML under x.png is not shown at all", async () => {
    const zip = new File(
      [zipSync({ "a/pic.png": strToU8(EVIL_SVG), "a/x.png": strToU8("<!doctype html><script>alert(1)</script>"), "a/real.png": PNG })],
      "imgs.zip",
    );
    const r = await ws.fromFileList([zip], { add: true });
    await ws.addFiles(r.files);
    expect(await shown(ws, "imgs/pic.png")!.text()).not.toMatch(/script|onload/);
    expect(ws.urlFor("imgs/x.png")).toBeUndefined();
    expect(shown(ws, "imgs/real.png")!.type).toBe("image/png");
  });
  it("a PNG named .gif is shown as PNG; a dropped file never keeps its claimed type", async () => {
    await ws.addFiles([{ path: "odd.gif", kind: "image", blob: new Blob([PNG], { type: "text/html" }), size: PNG.length }]);
    expect(ws.files.value.get("odd.gif")!.blob!.type).toBe("image/gif");
    expect(shown(ws, "odd.gif")!.type).toBe("image/png");
  });
  it(".svgz is decompressed and sanitised for display; the original bytes are exported", async () => {
    const gz = gzipSync(strToU8(EVIL_SVG));
    await ws.addFiles([{ path: "d.svgz", kind: "image", blob: new Blob([gz]), size: gz.length }]);
    const text = await shown(ws, "d.svgz")!.text();
    expect(text).toContain("<rect");
    expect(text).not.toMatch(/script|onload/);
    const z = unzipSync(new Uint8Array(await (await ws.zipAll()).arrayBuffer()));
    expect(z["d.svgz"]).toEqual(gz);
  });
  it("removing the shown file moves the address bar to the next one", async () => {
    await ws.addFiles([{ path: "b.md", kind: "md", text: "b", size: 1 }]);
    ws.open("b.md");
    expect(location.hash).toBe("#/b.md");
    ws.removeFile("b.md");
    expect(ws.current.value).toBe("README.md");
    expect(location.hash).toBe("#/README.md");
  });
  it("counts folder renames and labels one file in the singular", async () => {
    const zip = new File([zipSync({ "x/a.md": strToU8("a") })], "imgs.zip");
    const r = await ws.fromFileList([zip], { add: true });
    expect(r.files.map((f) => f.path)).toEqual(["imgs (2)/a.md"]);
    expect(r.renamedFolders).toBe(1);
    // two items, one of them junk: one file read
    const one = await ws.fromFileList([new File(["a"], "a.md"), new File(["x"], ".DS_Store")]);
    expect(one.label).toBe("1 file");
  });
  it("files opened during a restore wait for it, then get the unsaved-edits question", async () => {
    let release!: () => void;
    idb.get = () =>
      new Promise(
        (res) => (release = () => res({ files: [{ path: "old.md", kind: "md", text: "edited", size: 6, dirty: true }], current: "old.md", label: "Old" })),
      );
    const ask = vi.fn(() => false);
    vi.stubGlobal("confirm", ask);
    const pending = ws.restore();
    const opening = ws.addFiles([{ path: "new.md", kind: "md", text: "new", size: 3 }], { replace: true, label: "New" });
    // (the read starts after a look at the tombstone database)
    await vi.waitUntil(() => release !== undefined);
    release();
    await pending;
    expect(await opening).toBe(false);
    expect(ask).toHaveBeenCalledOnce();
    expect([...ws.files.value.keys()]).toEqual(["old.md"]);
    ask.mockReturnValue(true);
    await ws.addFiles([{ path: "new.md", kind: "md", text: "new", size: 3 }], { replace: true, label: "New" });
    expect([...ws.files.value.keys()]).toEqual(["new.md"]);
    expect(ws.restored.value).toBe(true);
    vi.unstubAllGlobals();
  });
});
