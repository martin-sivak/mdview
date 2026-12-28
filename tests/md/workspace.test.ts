// @vitest-environment jsdom
// Regression tests for workspace bugs found in QA: hashes, entry files, zips,
// name collisions and SVG sanitising.
import { describe, expect, it } from "vitest";
import { gzipSync, zipSync, strToU8 } from "fflate";
import { docHash, folderEntry, parseDocHash } from "../../utils/md/paths";
import { gunzipLimited, looksLikeSvg, pickEntry, readZipSync, singleTopFolder, sniff, sortPaths, topNames, uniquePath, LIMITS } from "../../utils/md/vfs";
import { renderMarkdown, sanitizeSvg } from "../../utils/md/render";
import { PROFILES } from "../../utils/md/parser";
import { resolveLinks, type LinkContext } from "../../utils/md/links";

describe("document hashes", () => {
  it("round-trips names with #, %, ? and spaces, keeping the anchor", () => {
    for (const path of ["weird/a#b.md", "100% sure.md", "why?.md", "a b/c&d.md", "ünï/çødé.md"]) {
      const h = docHash(path, "Some Heading");
      expect(h.slice(2).split("#")).toHaveLength(2);
      expect(parseDocHash(h)).toEqual({ path, hash: "Some Heading" });
    }
    expect(docHash("weird/a#b.md")).toBe("#/weird/a%23b.md");
  });
  it("never throws on malformed escapes and still reads old encodeURI hashes", () => {
    expect(parseDocHash("#/Notes.md%")).toEqual({ path: "Notes.md%", hash: "" });
    expect(parseDocHash("#/a%E0%A4%A.md#%")).toEqual({ path: "a%E0%A4%A.md", hash: "%" });
    expect(parseDocHash(`#/${encodeURI("my docs/é.md")}`)).toEqual({ path: "my docs/é.md", hash: "" });
    expect(parseDocHash("#top")).toBeNull();
  });
});

describe("entry files", () => {
  it("prefers README over index at the same level", () => {
    expect(pickEntry(["index.md", "README.md"])).toBe("README.md");
    expect(pickEntry(["a.md", "index.md", "readme.markdown"])).toBe("readme.markdown");
    expect(sortPaths(["index.md", "b.md", "README.md"])).toEqual(["README.md", "index.md", "b.md"]);
  });
  it("finds a folder's README or index in any case and Markdown extension", () => {
    const paths = ["docs/Readme.markdown", "docs/sub/x.md", "guide/INDEX.MD", "only/notes.md", "both/index.md", "both/README.md"];
    expect(folderEntry("docs", paths)).toBe("docs/Readme.markdown");
    expect(folderEntry("guide", paths)).toBe("guide/INDEX.MD");
    expect(folderEntry("both", paths)).toBe("both/README.md");
    expect(folderEntry("only", paths)).toBeUndefined();
    expect(folderEntry("", ["a/README.md", "index.md"])).toBe("index.md");
  });
});

describe("zips", () => {
  it("skips '..' and '.' entries and entries that are also folders", () => {
    const zip = zipSync({ "..": strToU8("x"), "a/..": strToU8("x"), "b/.": strToU8("x"), "c/d.md": strToU8("# d"), ok: strToU8("x") });
    const paths = readZipSync(zip).files.map((f) => f.path);
    expect(paths.sort()).toEqual(["c/d.md", "ok"]);
    expect(paths).not.toContain("");
  });
  it("reports a file that clashes with a folder name", () => {
    const r = readZipSync(zipSync({ a: strToU8("file"), "a/b.md": strToU8("b") }));
    expect(r.files.map((f) => f.path)).toEqual(["a/b.md"]);
    expect(r.skippedCount).toBe(1);
    expect(r.skipped.join()).toMatch(/a \(a folder has the same name\)/);
  });
  it("counts every entry beyond the limit", () => {
    const entries: Record<string, Uint8Array> = {};
    for (let i = 0; i < LIMITS.zipEntries + 51; i++) entries[`f${i}.md`] = strToU8("x");
    const r = readZipSync(zipSync(entries, { level: 0 }));
    expect(r.files).toHaveLength(LIMITS.zipEntries);
    expect(r.skippedCount).toBe(51);
    expect(r.skipped.join()).toMatch(/51 entries beyond/);
  });
  it("places a zip under a prefix (used when adding to an open workspace)", () => {
    const zip = zipSync({ "proj/README.md": strToU8("# r"), "proj/a/b.md": strToU8("b") });
    expect(
      readZipSync(zip, "nested/")
        .files.map((f) => f.path)
        .sort(),
    ).toEqual(["nested/README.md", "nested/a/b.md"]);
  });
});

describe("name collisions", () => {
  it("adds a numbered suffix before the extension", () => {
    const taken = new Set(["README.md", "README (2).md", "docs/a.png", "Makefile", "nested"]);
    const has = (p: string) => taken.has(p);
    expect(uniquePath("README.md", has)).toBe("README (3).md");
    expect(uniquePath("docs/a.png", has)).toBe("docs/a (2).png");
    expect(uniquePath("Makefile", has)).toBe("Makefile (2)");
    expect(uniquePath("nested", has)).toBe("nested (2)");
    expect(uniquePath("new.md", has)).toBe("new.md");
  });
  it("numbers folders at the end, whatever dots their names contain", () => {
    const has = (p: string) => ["v1.2", "release.v2"].includes(p);
    expect(uniquePath("v1.2", has, { folder: true })).toBe("v1.2 (2)");
    expect(uniquePath("release.v2", has, { folder: true })).toBe("release.v2 (2)");
  });
  it("knows the top-level names and a single top folder", () => {
    expect([...topNames(["README.md", "a/b.md", "a/c/d.md"])]).toEqual(["README.md", "a"]);
    expect(singleTopFolder(["myproj/README.md", "myproj/sub/x.md"])).toBe("myproj");
    expect(singleTopFolder(["myproj/README.md", "other.md"])).toBeUndefined();
    expect(singleTopFolder(["README.md"])).toBeUndefined();
  });
});

describe("sanitizeSvg", () => {
  const parsesAsSvg = (s: string) => {
    const doc = new DOMParser().parseFromString(s, "image/svg+xml");
    return !doc.querySelector("parsererror") && doc.documentElement.localName === "svg";
  };
  it("handles an Illustrator DOCTYPE with an internal subset", () => {
    const ai = `<?xml version="1.0" encoding="utf-8"?>
<!-- Generator: Adobe Illustrator 16.0.0 -->
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [
	<!ENTITY ns_flows "http://ns.adobe.com/Flows/1.0/">
]>
<svg version="1.1" xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="red"/></svg>`;
    const out = sanitizeSvg(ai);
    expect(out.startsWith("<svg")).toBe(true);
    expect(out).not.toContain("]&gt;");
    expect(out).toContain('fill="red"');
    expect(parsesAsSvg(out)).toBe(true);
  });
  it("drops stray text before the root (a ] inside an entity, or a copy stored by an older version)", () => {
    const tricky = sanitizeSvg('<!DOCTYPE svg [ <!ENTITY x "a]b"> ]><svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>');
    expect(tricky.startsWith("<svg")).toBe(true);
    expect(parsesAsSvg(tricky)).toBe(true);
    const legacy = sanitizeSvg(
      ']&gt;\n<svg version="1.1" xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="red"></rect></svg>',
    );
    expect(legacy.startsWith("<svg")).toBe(true);
    expect(parsesAsSvg(legacy)).toBe(true);
    expect(sanitizeSvg("no svg here")).toBe("");
  });
  it("is not fooled by <svg inside a leading comment", () => {
    const out = sanitizeSvg(`<!-- <svg onload="x()"> --><svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>`);
    expect(out.startsWith("<svg")).toBe(true);
    expect(out).not.toContain("onload");
  });
  it("keeps camelCase SVG names and writes XML-safe output", () => {
    const out = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><linearGradient id="g" gradientUnits="userSpaceOnUse"/><rect fill="url(#g)" width="10" height="10"/><text>a\u00a0b</text></svg>',
    );
    expect(out).toContain('viewBox="0 0 10 10"');
    expect(out).toContain("<linearGradient");
    expect(out).toContain('fill="url(#g)"');
    expect(out).not.toContain("&nbsp;");
    expect(parsesAsSvg(out)).toBe(true);
  });
  it("removes script, handlers, foreignObject and javascript: links", () => {
    const out = sanitizeSvg(
      '<svg xmlns="http://www.w3.org/2000/svg" onload="window.PWNED=1"><script>window.PWNED=2</script><rect width="10" height="10"/><foreignObject><iframe src="javascript:parent.PWNED=3"></iframe></foreignObject><a href="javascript:alert(1)"><rect/></a></svg>',
    );
    expect(out).not.toMatch(/script|onload|foreignObject|javascript:|iframe/i);
  });
  it("cannot reach the network when opened as a document", () => {
    const out = sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
<style>@import url(http://attacker/c.css);</style>
<style>.ok{fill:red}</style>
<style>.esc{background:u\\72l(http://attacker/e)}</style>
<image xlink:href="http://attacker/i"/><image href="http://attacker/i2"/>
<filter id="f"><feImage href="http://attacker/fe"/></filter>
<rect style="fill:url(http://attacker/f)" width="1" height="1"/>
<rect fill="url('http://attacker/p')" width="1" height="1"/>
<rect class="ok" fill="url(#g)" mask="url( '#m')" width="1" height="1"/>
<use href="#r"/><use xlink:href="http://attacker/u#x"/><use href="data:image/svg+xml,x"/>
<a href="http://attacker/link"><text>t</text></a>
</svg>`);
    expect(out).not.toContain("attacker");
    expect(out).not.toMatch(/@import|<image|feImage|data:/i);
    expect(out).toContain(".ok{fill:red}");
    expect(out).toContain('fill="url(#g)"');
    expect(out).toContain("mask=\"url( '#m')\"");
    expect(out).toContain('<use href="#r"');
    expect((out.match(/<use/g) ?? []).length).toBe(1);
  });
});

describe("links", () => {
  const PATHS = ["README.md", "weird/a#b.md", "docs/Readme.markdown", "docs/x.md", "guide/INDEX.MD"];
  function run(src: string, extra: Partial<LinkContext> = {}) {
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown(src, PROFILES.everything.features).html;
    resolveLinks(root, { path: "README.md", paths: PATHS, has: (p) => PATHS.includes(p), urlFor: (p) => `blob:test/${p}`, remoteImages: true, ...extra });
    return root;
  }
  it("links to folders open their README or index in any case", () => {
    const as = run("[d](docs) [g](guide/) [w](weird/a%23b.md#Top)").querySelectorAll("a");
    expect(as[0]!.getAttribute("data-internal")).toBe("docs/Readme.markdown");
    expect(as[1]!.getAttribute("data-internal")).toBe("guide/INDEX.MD");
    expect(as[2]!.getAttribute("data-internal")).toBe("weird/a#b.md");
    expect(as[2]!.getAttribute("href")).toBe("#/weird/a%23b.md#Top");
  });
  it("leaves elements alone when the context says so", () => {
    const seen = new WeakSet<Element>();
    const root = document.createElement("div");
    root.innerHTML = renderMarkdown("[x](docs/x.md) ![i](pic.png)", PROFILES.everything.features).html;
    root.querySelectorAll("a, img").forEach((el) => seen.add(el));
    resolveLinks(root, { path: "README.md", paths: PATHS, has: () => false, urlFor: () => undefined, remoteImages: true, skip: (el) => seen.has(el) });
    expect(root.querySelector("a")!.getAttribute("href")).toBe("docs/x.md");
    expect(root.querySelector("img")!.getAttribute("src")).toBe("pic.png");
  });
});

describe("sniffing", () => {
  const b = (s: string) => strToU8(s);
  it("recognises raster images by magic bytes", () => {
    expect(sniff(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toEqual({ kind: "raster", mime: "image/png" });
    expect(sniff(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toEqual({ kind: "raster", mime: "image/jpeg" });
    expect(sniff(b("GIF89a...."))).toEqual({ kind: "raster", mime: "image/gif" });
    expect(sniff(b("RIFF\0\0\0\0WEBPVP8 "))).toEqual({ kind: "raster", mime: "image/webp" });
    expect(sniff(b("\0\0\0\x1cftypavif"))).toEqual({ kind: "raster", mime: "image/avif" });
    expect(sniff(gzipSync(b("<svg/>")))).toEqual({ kind: "gzip" });
  });
  it("recognises SVG after BOM, whitespace, prolog and comments, but not HTML", () => {
    expect(sniff(b("\uFEFF  <!-- c --> <svg xmlns='http://www.w3.org/2000/svg'/>")).kind).toBe("svg");
    expect(looksLikeSvg('<?xml version="1.0"?><svg/>')).toBe(true);
    expect(looksLikeSvg("<!DOCTYPE svg PUBLIC '-'><svg/>")).toBe(true);
    expect(looksLikeSvg("<SVG>")).toBe(true);
    expect(looksLikeSvg("<!doctype html><svg/>")).toBe(false);
    expect(sniff(b("<html><script>x</script>")).kind).toBe("unknown");
  });
  it("gunzips within a size limit", () => {
    expect(new TextDecoder().decode(gunzipLimited(gzipSync(b("<svg/>")))!)).toBe("<svg/>");
    expect(gunzipLimited(gzipSync(new Uint8Array(1_000_000)), 100_000)).toBeUndefined();
    expect(gunzipLimited(b("not gzip"))).toBeUndefined();
  });
});

describe("backup patches", () => {
  const base = "# Big\n" + Array.from({ length: 80000 }, (_, i) => `Line ${i} lorem ipsum dolor sit amet.`).join("\n");
  it("round-trips edits and refuses a different base", async () => {
    const { makePatch, applyPatch } = await import("../../utils/md/backup");
    for (const text of ["Typed " + base, base + "end", base.slice(0, 500) + "MID" + base.slice(520), "", base, "A1" + base + "Z9"]) {
      const p = makePatch(base, text)!;
      expect(applyPatch(base, p)).toBe(text);
    }
    const p = makePatch(base, "X" + base)!;
    expect(p.spans).toEqual([{ at: 0, del: 0, ins: "X" }]);
    expect(applyPatch(base + "!", p)).toBeUndefined();
    expect(applyPatch("Q" + base.slice(1), p)).toBeUndefined();
  });
  it("an edit at both ends of a 2.6 MB text is two small spans", async () => {
    const { makePatch, applyPatch, patchSize } = await import("../../utils/md/backup");
    const text = "A1" + base + "Z9";
    const p = makePatch(base, text)!;
    expect(p.spans).toHaveLength(2);
    expect(patchSize(p.spans)).toBeLessThan(200);
    expect(applyPatch(base, p)).toBe(text);
  });
  it("scattered edits within the limit round-trip; beyond it there is no patch", async () => {
    const { diffSpans, makePatch, applyPatch, MAX_SPANS } = await import("../../utils/md/backup");
    const edit = (n: number) => {
      const lines = base.split("\n");
      for (let k = 0; k < n; k++) lines[1 + Math.floor((k * (lines.length - 2)) / n)] += " EDIT";
      return lines.join("\n");
    };
    const forty = edit(40);
    const p = makePatch(base, forty)!;
    expect(p.spans.length).toBeLessThanOrEqual(MAX_SPANS);
    expect(applyPatch(base, p)).toBe(forty);
    // more edits than spans allowed: no patch (here with a limit of 5)
    expect(diffSpans(base, edit(10), 5)).toBeNull();
    // evenly spaced edits (a replace-all) are found one by one
    expect(diffSpans(base, edit(100))).toHaveLength(100);
    expect(diffSpans(base, edit(100), 50)).toBeNull();
  });
  it("500 scattered edits round-trip, and 2,048 are diffed quickly", async () => {
    const { makePatch, applyPatch, diffSpans, MAX_SPANS } = await import("../../utils/md/backup");
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const scatter = (n: number) => {
      const at = Array.from({ length: n }, () => Math.floor(rnd() * base.length)).sort((a, b) => a - b);
      const parts: string[] = [];
      let pos = 0;
      for (const p of at) {
        parts.push(base.slice(pos, p), "§");
        pos = p;
      }
      parts.push(base.slice(pos));
      return parts.join("");
    };
    const five = scatter(500);
    const p = makePatch(base, five)!;
    expect(p).not.toBeNull();
    expect(applyPatch(base, p)).toBe(five);
    expect(JSON.stringify(p).length).toBeLessThan(40_000);
    const many = scatter(MAX_SPANS);
    diffSpans(base, many); // warm up
    const t0 = performance.now();
    const spans = diffSpans(base, many);
    // about 12 ms on a laptop; the bound leaves room for a loaded test machine
    expect(performance.now() - t0).toBeLessThan(200);
    expect(spans).not.toBeNull();
  });
  it("unrelated texts finish quickly", async () => {
    const { diffSpans } = await import("../../utils/md/backup");
    const other = "z".repeat(base.length);
    const t0 = performance.now();
    const spans = diffSpans(base, other);
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(spans).toHaveLength(1);
  });
});
