// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { PRESETS, FONTS, compileStyles, parseStyleFile, safeValue, styleFile } from "../../utils/md/styles";
import { DEFAULTS, sanitizeSettings } from "../../utils/md/settings";
import { displayText, displayUrl, loadRemote, parseTarget, readCapped } from "../../utils/md/remote";
import { inlineRemoteImages, prepareExportLinks } from "../../utils/md/exportLinks";
import { sanitizeForExport } from "../../utils/md/render";

describe("style values", () => {
  it("accepts ordinary CSS values, presets and fonts", () => {
    for (const v of [
      "1.2em",
      "#333",
      "rgb(1 2 3 / 50%)",
      "calc((1em + 2px) * 2)",
      "clamp(1rem, 2vw, 3rem)",
      "var(--md-ink)",
      "1px solid color-mix(in srgb, red 20%, transparent)",
      '"Iowan Old Style", serif',
    ])
      expect(safeValue(v), v).toBe(v);
    for (const f of FONTS) expect(safeValue(f.value), f.value).toBe(f.value);
    for (const p of PRESETS) for (const el of Object.values(p.styles)) for (const v of Object.values(el)) if (v) expect(safeValue(v), `${p.id}: ${v}`).toBe(v);
  });

  it("refuses anything that could load a resource or break out", () => {
    for (const v of [
      "url(https://x.test/a.png)",
      'image-set("https://x.test/a.png" 1x)',
      '-webkit-image-set("//x.test/a.png" 1x)',
      "image(https://x.test/a.png)",
      "cross-fade(red, blue)",
      "element(#a)",
      "paint(x)",
      "src(x)",
      "linear-gradient(red, blue) , url(x)",
      "\\75 rl(x)",
      "u\\72l(x)",
      '"https://x.test/a.png"',
      "'//x.test'",
      "red; background: blue",
      "x} body{",
      "@import x",
      "a /* b */",
      "x".repeat(201),
    ])
      expect(safeValue(v), v).toBeNull();
  });

  it("drops unsafe values from imported files and compiled CSS", () => {
    const json = JSON.stringify({
      mdview: "styles",
      preset: "mdview",
      overrides: { h1: { color: "red", background: 'image-set("https://x.test/p.png" 1x)' } },
    });
    const { overrides } = parseStyleFile(json);
    expect(overrides.h1).toEqual({ color: "red" });
    const css = compileStyles({ h1: { background: "image-set('//x.test/p.png' 1x)", color: "blue" } });
    expect(css).not.toMatch(/image-set|x\.test/);
    expect(css).toMatch(/color: blue/);
  });

  it("explains a file that is not JSON instead of showing the parser error", () => {
    expect(() => parseStyleFile("{nope")).toThrow(/not a valid mdview style file/);
    expect(() => parseStyleFile("{}")).toThrow(/Not an mdview style file/);
    expect(parseStyleFile(styleFile("mdview", {})).preset).toBe("mdview");
  });
});

describe("saved settings", () => {
  it("falls back to the default per field", () => {
    const s = sanitizeSettings({
      styles: null,
      showTree: "no",
      profile: "nope",
      preset: "paper",
      featureOverrides: { math: false, bogus: true, tables: "x" },
      editLayout: "sideways",
    });
    expect(s.styles).toEqual({});
    expect(s.showTree).toBe(true);
    expect(s.profile).toBe(DEFAULTS.profile);
    expect(s.preset).toBe("paper");
    expect(s.featureOverrides).toEqual({ math: false });
    expect(s.editLayout).toBe("split");
  });
  it("survives anything that is not an object", () => {
    for (const v of [null, 1, "x", [], true]) expect(sanitizeSettings(v)).toEqual(DEFAULTS);
  });
  it("keeps valid values, including a saved choice to load remote images", () => {
    const s = sanitizeSettings({ remoteImages: true, styles: { h1: { color: "red", size: 3 }, h2: "x" }, syncScroll: false, editLayout: "editor" });
    expect(s.remoteImages).toBe(true);
    expect(s.styles).toEqual({ h1: { color: "red" } });
    expect(s.syncScroll).toBe(false);
    expect(s.editLayout).toBe("editor");
  });
  it("does not load remote images unless asked", () => {
    expect(DEFAULTS.remoteImages).toBe(false);
  });
});

describe("remote targets", () => {
  it("adds https:// to bare hosts only", () => {
    expect(parseTarget("github.com/a/b")).toMatchObject({ kind: "github-tree", owner: "a", repo: "b" });
    expect(parseTarget("example.com/x.md")).toEqual({ kind: "url", url: "https://example.com/x.md" });
    expect(parseTarget("localhost:3000/x.md")).toEqual({ kind: "url", url: "https://localhost:3000/x.md" });
    expect(parseTarget("http://example.com/x.md")).toEqual({ kind: "url", url: "http://example.com/x.md" });
  });
  it("refuses other schemes with a clear message", () => {
    for (const v of ["ftp://x.test/y.md", "javascript:alert(1)", "data:text/plain,hi", "file:///etc/passwd"])
      expect(() => parseTarget(v), v).toThrow(/Only http:\/\/ and https:\/\/ links/);
    expect(() => parseTarget("not a link")).toThrow(/does not look like a link/);
    expect(() => parseTarget("  ")).toThrow(/Enter a link/);
  });
  it("passes the abort signal to every request and reports a cancel as such", async () => {
    const ctrl = new AbortController();
    let seen: AbortSignal | undefined;
    const f = ((_u: string, init?: RequestInit) => {
      seen = init?.signal ?? undefined;
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError"))));
    }) as typeof fetch;
    const p = loadRemote("https://example.com/a.md", f, undefined, ctrl.signal);
    ctrl.abort();
    await expect(p).rejects.toMatchObject({ name: "AbortError" });
    expect(seen).toBe(ctrl.signal);
  });
});

describe("export links", () => {
  it("turns links to other documents into text and keeps in-page anchors", () => {
    const root = document.createElement("div");
    root.innerHTML = `
      <a href="#/guide/flavours.md" data-internal="guide/flavours.md">Flavours</a>
      <a href="#/README.md#setup" data-internal="README.md" data-hash="setup">Setup</a>
      <a href="#top" data-hash="top">Top</a>
      <a href="blob:x" data-image="img/a.png">pic</a>
      <a href="#" data-download="data.csv">csv</a>
      <a href="https://x.test">ext</a>
      <ul><li class="task-list-item"><input type="checkbox" data-task="0"> do</li></ul>`;
    prepareExportLinks(root, "README.md");
    const links = Array.from(root.querySelectorAll("a")).map((a) => [a.textContent, a.getAttribute("href")]);
    expect(links).toEqual([
      ["Setup", "#setup"],
      ["Top", "#top"],
      ["ext", "https://x.test"],
    ]);
    expect(Array.from(root.querySelectorAll("span.export-unlinked")).map((s) => s.textContent)).toEqual(["Flavours", "pic", "csv"]);
    const box = root.querySelector("input")!;
    expect(box.disabled).toBe(true);
    expect(box.hasAttribute("data-task")).toBe(false);
    // the export sanitises the body once more: what was fixed up must survive it
    const out = document.createElement("div");
    out.innerHTML = sanitizeForExport(root.innerHTML);
    expect(out.querySelector("input[type=checkbox]")?.hasAttribute("disabled")).toBe(true);
    expect(out.innerHTML).not.toMatch(/href="[^"]*(flavours|blob:)/);
    expect(out.querySelectorAll("span.export-unlinked")).toHaveLength(3);
    expect(out.querySelector('a[href="#setup"]')).not.toBeNull();
  });
});

describe("export never loads remote resources", () => {
  const html = `<p><img src="https://x.test/a.png" alt="A cat" srcset="https://x.test/b.png 2x"></p>
    <video src="https://x.test/v.mp4"></video><svg><image href="https://x.test/s.png"></image></svg>
    <span style="background:url(https://x.test/t.png)">x</span><a href="https://x.test/page">link</a>`;
  it("uses a text placeholder when remote images are off, without fetching", async () => {
    const root = document.createElement("div");
    root.innerHTML = html;
    let calls = 0;
    await inlineRemoteImages(root, { fetchImages: false, fetcher: (async () => (calls++, new Response())) as typeof fetch });
    expect(calls).toBe(0);
    expect(root.textContent).toContain("[image: A cat — https://x.test/a.png]");
    expect(root.querySelector("img, video")).toBeNull();
    expect(root.innerHTML).not.toMatch(/(src|srcset|href|style)="[^"]*x\.test\/(a|b|v|s|t)\./);
    expect(root.querySelector("a")?.getAttribute("href")).toBe("https://x.test/page");
  });
  it("falls back to the placeholder when the fetch fails, is too big or is not a raster image", async () => {
    for (const fetcher of [
      (async () => {
        throw new TypeError("CORS");
      }) as typeof fetch,
      (async () => new Response(new Uint8Array(64), { headers: { "content-type": "image/png" } })) as typeof fetch,
      (async () => new Response("<svg/>", { headers: { "content-type": "image/svg+xml" } })) as typeof fetch,
    ]) {
      const root = document.createElement("div");
      root.innerHTML = '<img src="https://x.test/a.png" alt="A">';
      await inlineRemoteImages(root, { fetchImages: true, fetcher, maxBytes: 16 });
      expect(root.querySelector("img")).toBeNull();
      expect(root.textContent).toBe("[image: A — https://x.test/a.png]");
    }
  });
  it("embeds a small remote image as a data URI", async () => {
    const root = document.createElement("div");
    root.innerHTML = '<img src="https://x.test/a.png" alt="A">';
    await inlineRemoteImages(root, {
      fetchImages: true,
      fetcher: (async () => new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "content-type": "image/png" } })) as typeof fetch,
    });
    expect(root.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,iVBORw==");
  });
});

describe("remote size limits", () => {
  const stream = (chunks: number, size: number) => {
    let n = 0;
    let pulled = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(c) {
        pulled++;
        if (n++ >= chunks) c.close();
        else c.enqueue(new Uint8Array(size));
      },
    });
    return { res: new Response(body), pulled: () => pulled };
  };
  it("stops reading as soon as the cap is passed", async () => {
    const s = stream(1000, 1024 * 1024);
    await expect(readCapped(s.res, 10 * 1024 * 1024)).rejects.toThrow("That file is larger than 10 MB");
    expect(s.pulled()).toBeLessThan(20);
  });
  it("refuses a declared Content-Length over the cap before reading", async () => {
    const res = new Response("x", { headers: { "content-length": String(300 * 1024 * 1024) } });
    await expect(readCapped(res, 10 * 1024 * 1024)).rejects.toThrow(/larger than 10 MB/);
  });
  it("caps a plain document at 10 MB but lets a zip through to the zip limit", async () => {
    const big = new Uint8Array(11 * 1024 * 1024);
    await expect(loadRemote("https://x.test/a.md", (async () => new Response(big)) as typeof fetch)).rejects.toThrow(/larger than 10 MB/);
    const zipHead = big.slice();
    zipHead.set([0x50, 0x4b, 0x03, 0x04]);
    // gets past the size check and fails later only because it is not a real zip
    await expect(loadRemote("https://x.test/a.bin", (async () => new Response(zipHead)) as typeof fetch)).rejects.not.toThrow(/larger than/);
  });
});

describe("text shown in messages", () => {
  it("shows only the parsed host and path of a link", () => {
    // kept percent-encoded: spaces show as %20, so a path cannot pose as a sentence
    expect(displayUrl("https://evil.test/a.md\n\nYour files are safe")).toBe("evil.test/a.mdYour%20files%20are%20safe");
    const shown = displayUrl("https://evil.test/a.md\n\nPress OK\u202e");
    expect(shown).not.toMatch(/[\n\u202e]/);
    expect(shown.startsWith("evil.test/")).toBe(true);
    expect(displayUrl("https://x.test/" + "a".repeat(200)).length).toBe(80);
    expect(displayUrl("javascript:alert(1)")).toBe("this link");
  });
  it("strips control and bidi characters from names", () => {
    expect(displayText("a\u202Egpj.md\n\tb")).toBe("a gpj.md b");
  });
});

describe("zips opened from a link", async () => {
  const { zipSync, strToU8 } = await import("fflate");
  const { readLinkZip } = await import("../../utils/md/linkZip");
  const { REMOTE_LIMITS } = await import("../../utils/md/remote");

  it("skips an entry declared over 10 MB without inflating it", () => {
    const zip = zipSync({ "README.md": new Uint8Array(11 * 1024 * 1024), "ok.md": strToU8("# Fine") }, { level: 9 });
    expect(zip.length).toBeLessThan(200 * 1024);
    const t = performance.now();
    const r = readLinkZip(zip, REMOTE_LIMITS);
    expect(performance.now() - t).toBeLessThan(100);
    expect(r.files.map((f) => f.path)).toEqual(["ok.md"]);
    expect(r.skipped).toEqual(["README.md (larger than 10 MB)"]);
  });

  it("enforces the total across entries", () => {
    const zip = zipSync({ "a.md": new Uint8Array(900), "b.md": new Uint8Array(900), "c.md": new Uint8Array(900), "d.md": new Uint8Array(900) });
    const r = readLinkZip(zip, { doc: 1000, image: 1000, total: 2000 });
    expect(r.files.map((f) => f.path).sort()).toEqual(["a.md", "b.md"]);
    expect(r.skipped).toHaveLength(2);
    expect(r.skipped[0]).toMatch(/may total/);
  });

  it("stops inflating when a declared size lies", () => {
    const zip = zipSync({ "big.md": new Uint8Array(50000), "ok.md": strToU8("# Fine") }, { level: 9 });
    // rewrite big.md's uncompressed size in the central directory to 10 bytes
    const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    for (let i = zip.length - 22; i >= 0; i--) {
      if (dv.getUint32(i, true) !== 0x02014b50) continue;
      const nameLen = dv.getUint16(i + 28, true);
      if (new TextDecoder().decode(zip.subarray(i + 46, i + 46 + nameLen)) === "big.md") dv.setUint32(i + 24, 10, true);
    }
    const r = readLinkZip(zip, { doc: 100000, image: 100000, total: 1000000 });
    expect(r.files.map((f) => f.path)).toEqual(["ok.md"]);
    // inflating stops 1 KB past the declared size: the entry is damaged
    expect(r.skipped).toEqual(["big.md (damaged)"]);
  });

  it("fails with a clear message when nothing usable remains", async () => {
    const zip = zipSync({ "README.md": new Uint8Array(11 * 1024 * 1024) }, { level: 9 });
    await expect(loadRemote("https://x.test/a.zip", (async () => new Response(zip)) as typeof fetch)).rejects.toThrow(
      "Nothing in that zip could be opened. Skipped: README.md (larger than 10 MB)",
    );
  });

  it("applies the link limits to GitHub trees", async () => {
    const f = (async (u: string) => {
      if (u.includes("/git/trees/"))
        return Response.json({
          tree: [
            { path: "README.md", type: "blob", size: 60 * 1024 * 1024 },
            { path: "docs/a.md", type: "blob", size: 10 },
            { path: "img/x.png", type: "blob", size: 30 * 1024 * 1024 },
          ],
        });
      return new Response("# A");
    }) as typeof fetch;
    const r = await loadRemote("https://github.com/o/r/tree/main", f);
    expect(r.files.map((x) => x.path)).toEqual(["docs/a.md"]);
    expect(r.skipped).toEqual(["README.md (larger than 10 MB)", "img/x.png (larger than 20 MB)"]);
  });
});

describe("long hosts in messages", () => {
  it("keeps the end of the host visible", () => {
    const shown = displayUrl("https://raw.githubusercontent.com.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.evil.example/owner/repo/main/README.md");
    expect(shown).toMatch(/^….*evil\.example\//);
    expect(shown.length).toBeLessThanOrEqual(80);
  });
});

describe("zips whose entries share data", async () => {
  const { deflateSync, zipSync, strToU8 } = await import("fflate");
  const { readLinkZip } = await import("../../utils/md/linkZip");
  const { readZipSync } = await import("../../utils/md/vfs");
  const { REMOTE_LIMITS } = await import("../../utils/md/remote");

  /** One deflate stream of ~10 MB of "a", and `n` directory entries all pointing at it */
  function overlapZip(n: number, declared: (comp: number) => number): Uint8Array {
    const data = deflateSync(new Uint8Array(10 * 1024 * 1024).fill(97), { level: 9 });
    const name = strToU8("d0.md");
    const local = new Uint8Array(30 + name.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(8, 8, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, declared(data.length), true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(data, 30 + name.length);
    const cds: Uint8Array[] = [];
    for (let i = 0; i < n; i++) {
      const nm = strToU8(`d${i}.md`);
      const cd = new Uint8Array(46 + nm.length);
      const v = new DataView(cd.buffer);
      v.setUint32(0, 0x02014b50, true);
      v.setUint16(10, 8, true);
      v.setUint32(20, data.length, true);
      v.setUint32(24, declared(data.length), true);
      v.setUint16(28, nm.length, true);
      v.setUint32(42, 0, true);
      cd.set(nm, 46);
      cds.push(cd);
    }
    const cdLen = cds.reduce((a, c) => a + c.length, 0);
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, n, true);
    ev.setUint16(10, n, true);
    ev.setUint32(12, cdLen, true);
    ev.setUint32(16, local.length, true);
    const out = new Uint8Array(local.length + cdLen + 22);
    out.set(local, 0);
    let at = local.length;
    for (const c of cds) {
      out.set(c, at);
      at += c.length;
    }
    out.set(end, at);
    return out;
  }

  for (const [label, declared] of [
    ["declaring size 0", () => 0],
    ["declaring their compressed size", (c: number) => c],
  ] as const) {
    it(`a link zip of 2,000 entries ${label} finishes fast with the copies refused`, () => {
      const zip = overlapZip(2000, declared);
      const t = performance.now();
      const r = readLinkZip(zip, REMOTE_LIMITS);
      expect(performance.now() - t).toBeLessThan(1000);
      // the copies share data; the first understates its size, so it is damaged too
      expect(r.files).toHaveLength(0);
      expect(r.skipped.filter((s) => s.endsWith("(damaged)"))).toHaveLength(2000);
    });
    it(`a local zip of 2,000 entries ${label} finishes fast with the copies refused`, () => {
      const zip = overlapZip(2000, declared);
      const t = performance.now();
      const r = readZipSync(zip);
      expect(performance.now() - t).toBeLessThan(1000);
      expect(r.skipped.filter((s) => s.endsWith("(damaged)")).length).toBeGreaterThanOrEqual(1999);
    });
  }

  it("charges inflation to an overall budget", () => {
    // honest 2 MB entries under a 3 MB entry limit, with a 5 MB budget: two
    // are kept, the third runs out of budget part-way, the rest are not read
    const files: Record<string, Uint8Array> = {};
    for (let i = 0; i < 6; i++) files[`f${i}.md`] = new Uint8Array(2 * 1024 * 1024).fill(97 + i);
    const zip = zipSync(files, { level: 1 });
    const t = performance.now();
    const r = readLinkZip(zip, { doc: 3 * 1024 * 1024, image: 3 * 1024 * 1024, total: 50 * 1024 * 1024, budget: 5 * 1024 * 1024 });
    expect(performance.now() - t).toBeLessThan(500);
    expect(r.files).toHaveLength(2);
    expect(r.skipped).toHaveLength(4);
    expect(r.skipped.every((s) => /may total/.test(s))).toBe(true);
  });

  it("leaves ordinary zips alone", () => {
    const zip = zipSync({ "a.md": strToU8("# A"), "img/x.png": new Uint8Array([137, 80, 78, 71]), "b/c.md": strToU8("# C ".repeat(1000)) });
    for (const r of [readLinkZip(zip, REMOTE_LIMITS), readZipSync(zip)]) {
      expect(r.files.map((f) => f.path).sort()).toEqual(["a.md", "b/c.md", "img/x.png"]);
      expect(r.skipped).toEqual([]);
    }
  });
});

describe("zip names and one shared reader", async () => {
  const { deflateSync, strToU8 } = await import("fflate");
  const { readLinkZip } = await import("../../utils/md/linkZip");
  const { readZipSync, readZip } = await import("../../utils/md/vfs");
  const { decodeName } = await import("../../utils/md/zipIndex");
  const { REMOTE_LIMITS } = await import("../../utils/md/remote");

  const crc = (b: Uint8Array) => {
    let c = 0xffffffff;
    for (const x of b) {
      c ^= x;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  interface E {
    name: Uint8Array;
    data?: Uint8Array;
    flags?: number;
    extra?: Uint8Array;
    offset?: number;
    method?: number;
    size?: number;
  }
  /** A minimal zip writer: stored entries, raw name bytes, optional extra field, optional shared offset */
  function build(entries: E[]): Uint8Array {
    const parts: Uint8Array[] = [];
    const offsets: number[] = [];
    let at = 0;
    for (const e of entries) {
      if (e.offset !== undefined) {
        offsets.push(e.offset);
        continue;
      }
      const data = e.data ?? new Uint8Array(0);
      const h = new Uint8Array(30 + e.name.length);
      const v = new DataView(h.buffer);
      v.setUint32(0, 0x04034b50, true);
      v.setUint16(6, e.flags ?? 0, true);
      v.setUint16(8, e.method ?? 0, true);
      v.setUint32(18, data.length, true);
      v.setUint32(22, e.size ?? data.length, true);
      v.setUint16(26, e.name.length, true);
      h.set(e.name, 30);
      offsets.push(at);
      parts.push(h, data);
      at += h.length + data.length;
    }
    const cdStart = at;
    entries.forEach((e, i) => {
      const extra = e.extra ?? new Uint8Array(0);
      const src = e.offset !== undefined ? entries.find((x) => x.offset === undefined)! : e;
      const data = src.data ?? new Uint8Array(0);
      const c = new Uint8Array(46 + e.name.length + extra.length);
      const v = new DataView(c.buffer);
      v.setUint32(0, 0x02014b50, true);
      v.setUint16(8, e.flags ?? 0, true);
      v.setUint16(10, src.method ?? 0, true);
      v.setUint32(20, data.length, true);
      v.setUint32(24, e.size ?? src.size ?? data.length, true);
      v.setUint16(28, e.name.length, true);
      v.setUint16(30, extra.length, true);
      v.setUint32(42, offsets[i]!, true);
      c.set(e.name, 46);
      c.set(extra, 46 + e.name.length);
      parts.push(c);
      at += c.length;
    });
    const end = new Uint8Array(22);
    const ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, at - cdStart, true);
    ev.setUint32(16, cdStart, true);
    parts.push(end);
    const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
    let o = 0;
    for (const p of parts) (out.set(p, o), (o += p.length));
    return out;
  }
  const bytes = (...xs: (string | number[])[]) => new Uint8Array(xs.flatMap((x) => (typeof x === "string" ? [...strToU8(x)] : x)));

  it("decodes names: flagged UTF-8, unflagged UTF-8 (Finder, Info-ZIP), otherwise CP437", () => {
    expect(decodeName(strToU8("café ü.md"), true)).toBe("café ü.md");
    expect(decodeName(strToU8("café ü.md"), false)).toBe("café ü.md");
    expect(decodeName(bytes("caf", [0x82], ".md"), false)).toBe("café.md");
    expect(decodeName(bytes([0x80], "uro.md"), false)).toBe("Çuro.md");
  });

  it("gives the same names locally and from a link", () => {
    const zip = build([
      { name: strToU8("proj/sub/café ü.md"), data: strToU8("# a") },
      { name: bytes("proj/sub/caf", [0x82], ".md"), data: strToU8("# b") },
      { name: bytes("proj/sub/", [0x80], "uro.md"), data: strToU8("# c") },
    ]);
    for (const r of [readZipSync(zip), readLinkZip(zip, REMOTE_LIMITS)])
      expect(r.files.map((f) => f.path).sort()).toEqual(["sub/café ü.md", "sub/café.md", "sub/Çuro.md"]);
  });

  it("honours the Info-ZIP Unicode Path field only while its checksum matches", () => {
    const raw = bytes("caf", [0x82], ".md");
    const field = (sum: number, name: string) => {
      const n = strToU8(name);
      const x = new Uint8Array(4 + 5 + n.length);
      const v = new DataView(x.buffer);
      v.setUint16(0, 0x7075, true);
      v.setUint16(2, 5 + n.length, true);
      x[4] = 1;
      v.setUint32(5, sum, true);
      x.set(n, 9);
      return x;
    };
    expect(readZipSync(build([{ name: raw, data: strToU8("x"), extra: field(crc(raw), "Unicode ✓.md") }])).files[0]!.path).toBe("Unicode ✓.md");
    expect(readZipSync(build([{ name: raw, data: strToU8("x"), extra: field(crc(raw) ^ 1, "Stale.md") }])).files[0]!.path).toBe("café.md");
  });

  it("refuses shared data fast even when names hold 0x80-0x9F bytes (no UTF-8 flag)", async () => {
    const data = deflateSync(new Uint8Array(20 * 1024 * 1024).fill(97), { level: 9 });
    const entries: E[] = [{ name: bytes("d/", [0x80], "n0.md"), data, method: 8, size: 0 }];
    for (let i = 1; i < 3000; i++) entries.push({ name: bytes("d/", [0x80 + (i % 32)], `n${i}.md`), offset: 0, size: 0 });
    const zip = build(entries);
    expect(zip.length).toBeLessThan(200 * 1024);
    for (const read of [() => readZipSync(zip), () => readLinkZip(zip, REMOTE_LIMITS), () => readZip(zip)]) {
      const t = performance.now();
      const r = await read();
      expect(performance.now() - t).toBeLessThan(1000);
      // the copies share data, and the first understates its size
      expect(r.skipped.filter((s) => s.endsWith("(damaged)"))).toHaveLength(3000);
    }
  });

  it("stops at the declared size plus 1 KB, locally and from a link", () => {
    // 40 entries each declaring 10 KB but holding 10 MB: about 11 KB of work each
    const data = deflateSync(new Uint8Array(10 * 1024 * 1024).fill(97), { level: 9 });
    const entries: E[] = [];
    for (let i = 0; i < 40; i++) entries.push({ name: strToU8(`u${i}.md`), data, method: 8, size: 10 * 1024 });
    const zip = build(entries);
    for (const read of [() => readZipSync(zip), () => readLinkZip(zip, REMOTE_LIMITS)]) {
      const t = performance.now();
      const r = read();
      expect(performance.now() - t).toBeLessThan(300);
      expect(r.files).toHaveLength(0);
      expect(r.skipped.filter((s) => s.endsWith("(damaged)"))).toHaveLength(40);
    }
  });

  it("applies the local limits and budget (checked with small sizes)", () => {
    const files: E[] = [];
    for (let i = 0; i < 6; i++)
      files.push({
        name: strToU8(`f${i}.md`),
        data: deflateSync(new Uint8Array(2 * 1024 * 1024).fill(97 + i), { level: 1 }),
        method: 8,
        size: 2 * 1024 * 1024,
      });
    files.push({ name: strToU8("big.md"), data: deflateSync(new Uint8Array(4 * 1024 * 1024), { level: 1 }), method: 8, size: 4 * 1024 * 1024 });
    const zip = build(files);
    const t = performance.now();
    const r = readZipSync(zip, "", { doc: 3 * 1024 * 1024, image: 3 * 1024 * 1024, total: 100 * 1024 * 1024, budget: 5 * 1024 * 1024 });
    expect(performance.now() - t).toBeLessThan(500);
    expect(r.files.map((f) => f.path)).toEqual(["f0.md", "f1.md"]);
    expect(r.skippedCount).toBe(5);
    expect(r.skipped.every((s) => s.endsWith("(too large)"))).toBe(true);
  });

  it("has the lowered local limits", async () => {
    const { LOCAL_ZIP_LIMITS } = await import("../../utils/md/vfs");
    expect(LOCAL_ZIP_LIMITS).toEqual({ doc: 20 * 1024 * 1024, image: 64 * 1024 * 1024, total: 256 * 1024 * 1024, budget: 512 * 1024 * 1024 });
  });
});
