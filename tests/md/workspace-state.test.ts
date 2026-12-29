// @vitest-environment jsdom
// The workspace composable: replace/add, collisions, confirmations, SVG display
// copies and zip export. The tests share the module-level workspace and run in order.
import { describe, expect, it, vi } from "vitest";
vi.mock("idb-keyval", () => ({
  createStore: () => ({}),
  get: async () => undefined,
  getMany: async (k: string[]) => k.map(() => undefined),
  set: async () => {},
  setMany: async () => {},
  del: async () => {},
}));
import { zipSync, strToU8, unzipSync } from "fflate";
import { useWorkspace } from "../../composables/useWorkspace";
let n = 0;
const made: Blob[] = [];
(URL as any).createObjectURL = (b: Blob) => {
  made.push(b);
  return `blob:${++n}`;
};
(URL as any).revokeObjectURL = () => {};
const rel = (f: File, p: string) => {
  Object.defineProperty(f, "webkitRelativePath", { value: p });
  return f;
};
const zipFile = (name: string, e: Record<string, string>) => new File([zipSync(Object.fromEntries(Object.entries(e).map(([k, v]) => [k, strToU8(v)])))], name);
describe("workspace", () => {
  const ws = useWorkspace();
  it("replace strips a single top folder; label is the folder", async () => {
    const r = await ws.fromFileList([rel(new File(["# a"], "README.md"), "myproj/README.md"), rel(new File(["x"], "x.md"), "myproj/sub/x.md")]);
    expect(r.files.map((f) => f.path)).toEqual(["README.md", "sub/x.md"]);
    expect(r.label).toBe("myproj");
    await ws.addFiles(r.files, { replace: true, label: r.label });
    expect(ws.current.value).toBe("README.md");
  });
  it("add keeps a single zip as a folder, renamed when taken; loose files get (2)", async () => {
    const r = await ws.fromFileList([zipFile("sub.zip", { "proj/README.md": "# n" })], { add: true });
    expect(r.files.map((f) => f.path)).toEqual(["sub (2)/README.md"]);
    const loose = await ws.fromFileList([new File(["# other"], "README.md")], { add: true });
    const res = await ws.addFiles([...r.files, ...loose.files]);
    expect(res && res.renamed).toBe(1);
    expect(ws.files.value.get("README.md")!.text).toBe("# a");
    expect(ws.files.value.get("README (2).md")!.text).toBe("# other");
  });
  it("replace asks when there are edits; cancel keeps them", async () => {
    ws.updateText("README.md", "edited");
    const c = vi.fn(() => false);
    (globalThis as any).confirm = c;
    expect(await ws.addFiles([{ path: "z.md", kind: "md", text: "z", size: 1 }], { replace: true })).toBe(false);
    expect(ws.files.value.get("README.md")!.text).toBe("edited");
    expect(ws.removeFile("README.md")).toBe(false);
    expect(c).toHaveBeenCalledTimes(2);
  });
  it("svg: original kept, only sanitised copy gets a URL; zip has no traversal", async () => {
    const svg = '<?xml version="1.0"?><!DOCTYPE svg [ <!ENTITY a "b"> ]><svg xmlns="http://www.w3.org/2000/svg" onload="x()"><rect/></svg>';
    await ws.addFiles([
      { path: "ai.svg", kind: "image", blob: new Blob([svg], { type: "image/svg+xml" }), size: svg.length },
      { path: "../../escape.md", kind: "md", text: "e", size: 1 },
    ]);
    expect(await ws.files.value.get("ai.svg")!.blob!.text()).toBe(svg);
    ws.urlFor("ai.svg");
    const shown = await made.at(-1)!.text();
    expect(shown.startsWith("<svg")).toBe(true);
    expect(shown).not.toContain("onload");
    const z = unzipSync(new Uint8Array(await (await ws.zipAll()).arrayBuffer()));
    expect(Object.keys(z).some((k) => k.includes(".."))).toBe(false);
    expect(new TextDecoder().decode(z["ai.svg"])).toBe(svg);
  });
  it("counts zip entries", async () => {
    const r = await ws.fromFileList([zipFile("j.zip", { "data.json": "{}", "style.css": "a{}" })]);
    expect(r.files.map((f) => f.kind)).toEqual(["other", "other"]);
  });
});
