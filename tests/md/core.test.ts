// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { zipSync, strToU8 } from "fflate";
import { normalize, resolveRef, relativeTo, stripCommonRoot, isMarkdown } from "../../utils/md/paths";
import { readZipSync, decodeText, pickEntry, sortPaths, isJunk } from "../../utils/md/vfs";
import { splitFrontMatter } from "../../utils/md/frontmatter";
import { renderMarkdown } from "../../utils/md/render";
import { PROFILES } from "../../utils/md/parser";

const ALL = PROFILES.everything.features;
const html = (src: string, f = ALL) => renderMarkdown(src, f).html;

describe("paths", () => {
  it("normalises and resolves relative references", () => {
    expect(normalize("a/./b/../c//d\\e")).toBe("a/c/d/e");
    expect(normalize("../../x")).toBe("x");
    expect(resolveRef("docs/guide/intro.md", "../img/a%20b.png")).toEqual({ path: "docs/img/a b.png", hash: "", query: "" });
    expect(resolveRef("docs/intro.md", "<my file.md#Some Heading>")).toEqual({ path: "docs/my file.md", hash: "Some Heading", query: "" });
    expect(resolveRef("docs/intro.md", "/root.png?raw=1")).toEqual({ path: "root.png", hash: "", query: "raw=1" });
    expect(resolveRef("a.md", "https://x.org/a.png")).toBeNull();
    expect(resolveRef("a.md", "#top")).toBeNull();
    expect(resolveRef("a.md", "mailto:x@y.z")).toBeNull();
    expect(relativeTo("docs/guide/a.md", "docs/img/x.png")).toBe("../img/x.png");
    expect(relativeTo("a.md", "img/x.png")).toBe("img/x.png");
    expect(isMarkdown("A.MARKDOWN")).toBe(true);
  });
  it("strips one shared root folder only", () => {
    expect(stripCommonRoot(["p/a.md", "p/b/c.md"])("p/b/c.md")).toBe("b/c.md");
    expect(stripCommonRoot(["p/a.md", "q/b.md"])("p/a.md")).toBe("p/a.md");
    expect(stripCommonRoot(["a.md"])("a.md")).toBe("a.md");
  });
});

describe("workspace", () => {
  it("reads a zip, skips junk and strips the root folder", () => {
    const zip = zipSync({
      "proj/README.md": strToU8("# Hi"),
      "proj/img/a.png": new Uint8Array([137, 80, 78, 71]),
      "proj/.DS_Store": new Uint8Array([0]),
      "__MACOSX/proj/._README.md": new Uint8Array([0]),
      "proj/inner.zip": new Uint8Array([0]),
    });
    const { files, skipped } = readZipSync(zip);
    expect(files.map((f) => f.path).sort()).toEqual(["README.md", "img/a.png"]);
    expect(files.find((f) => f.path === "README.md")!.text).toBe("# Hi");
    expect(files.find((f) => f.path === "img/a.png")!.kind).toBe("image");
    expect(skipped.join()).toMatch(/nested zip/);
  });
  it("refuses entries over the size limit", () => {
    // small limits instead of a real 20 MB entry: same check, no 64 MB buffer
    const big = new Uint8Array(4097);
    const { files, skipped } = readZipSync(zipSync({ "a.md": strToU8("x"), "big.bin": big }, { level: 9 }), "", { doc: 4096, image: 4096 });
    expect(files.map((f) => f.path)).toEqual(["a.md"]);
    expect(skipped[0]).toMatch(/too large/);
  });
  it("decodes BOMs and falls back to Windows-1252", () => {
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, 0x68, 0x69]))).toBe("hi");
    expect(decodeText(new Uint8Array([0xff, 0xfe, 0x68, 0, 0x69, 0]))).toBe("hi");
    expect(decodeText(new Uint8Array([0x63, 0x61, 0x66, 0xe9]))).toBe("café");
  });
  it("orders folders first, README first, numbers naturally; picks the entry file", () => {
    expect(sortPaths(["b.md", "README.md", "z/a.md", "ch10.md", "ch2.md"])).toEqual(["z/a.md", "README.md", "b.md", "ch2.md", "ch10.md"]);
    expect(pickEntry(["docs/x.md", "docs/readme.md", "a.png"])).toBe("docs/readme.md");
    expect(pickEntry(["b.md", "a.md"])).toBe("a.md");
    expect(isJunk("x/.git/config")).toBe(true);
  });
});

describe("front matter", () => {
  it("parses YAML and TOML, keeps line offsets", () => {
    const y = splitFrontMatter("---\ntitle: Hello\ntags: [a, b]\n---\n# Body\n");
    expect(y.frontMatter!.data).toEqual({ title: "Hello", tags: ["a", "b"] });
    expect(y.body).toBe("# Body\n");
    expect(y.lineOffset).toBe(4);
    const t = splitFrontMatter('+++\ntitle = "T"\n+++\nx');
    expect(t.frontMatter!.data).toEqual({ title: "T" });
  });
  it("leaves a thematic break followed by text alone", () => {
    const s = splitFrontMatter("---\nJust a paragraph\n---\nmore");
    expect(s.frontMatter).toBeNull();
  });
  it("uses the front matter title, then the first H1", () => {
    expect(renderMarkdown("---\ntitle: FM\n---\n# H", ALL).title).toBe("FM");
    expect(renderMarkdown("text\n# H one", ALL).title).toBe("H one");
  });
});

describe("flavours", () => {
  it("GFM: tables, task lists, strikethrough, autolinks, footnotes", () => {
    const h = html(
      "| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] done\n- [ ] todo\n\n~~gone~~ https://example.org\n\nNote[^1].\n\n[^1]: The note.",
      PROFILES.gfm.features,
    );
    expect(h).toContain('<div class="table-wrap"><table');
    expect(h).toMatch(/<input[^>]*type="checkbox"[^>]*checked/);
    expect(h).toContain("<s>gone</s>");
    expect(h).toContain('<a href="https://example.org">');
    expect(h).toMatch(/footnote/);
  });
  it("GitHub alerts and Obsidian callouts, foldable with titles", () => {
    const h = html("> [!WARNING]\n> Careful.\n\n> [!tip]- Read *me*\n> Hidden body\n\n> plain quote");
    expect(h).toContain('class="callout callout-warning"');
    expect(h).toContain(">Warning</span>");
    expect(h).toContain("Careful.");
    expect(h).toMatch(/<details class="callout callout-tip"[^>]*><summary class="callout-title">.*Read <em>me<\/em>/);
    expect(h).toContain("<blockquote");
  });
  it("MkDocs admonitions and Pandoc / Docusaurus fenced divs", () => {
    const h = html(
      '!!! note "Heads up"\n    Body **bold**\n\n    - item\n\nafter\n\n???+ danger\n    open by default\n\n::: {.warning #w1}\nPandoc div\n:::\n\n:::tip[Docusaurus title]\nX\n:::\n\n::: aside\nplain div\n:::',
    );
    expect(h).toMatch(/callout-note[\s\S]*Heads up[\s\S]*<strong>bold<\/strong>[\s\S]*<li>item<\/li>/);
    expect(h).toMatch(/<\/div><\/div>\s*<p[^>]*>after<\/p>/);
    expect(h).toMatch(/<details class="callout callout-danger"[^>]*open/);
    expect(h).toMatch(/callout-warning"[^>]*id="w1"|id="w1"[^>]*callout-warning/);
    expect(h).toContain("Docusaurus title");
    // user classes are prefixed so they cannot pick up the app's utility classes
    expect(h).toContain('class="fenced-div user-aside"');
  });
  it("wiki links, embeds with sizes, tags, comments", () => {
    const h = html("See [[Other Page#Intro|the intro]] and [[Plain]].\n\n![[pic.png|300]] ![[Note]]\n\n%% secret %%visible", PROFILES.obsidian.features);
    expect(h).toContain('data-wikilink="Other Page#Intro"');
    expect(h).toContain(">the intro</a>");
    expect(h).toMatch(/<img[^>]*data-wikiembed="pic.png"[^>]*width="300"|<img[^>]*width="300"[^>]*data-wikiembed="pic.png"/);
    expect(h).toContain('data-wikiembed-note="Note"');
    expect(h).not.toContain("secret");
    expect(h).toContain("visible");
    expect(html("a #tag/sub b #123", PROFILES.obsidian.features)).toContain('<span class="tag">#tag/sub</span>');
    expect(html("a #tag/sub b #123", PROFILES.obsidian.features)).not.toContain("#123</span>");
  });
  it("Pandoc extras: sub/sup, definition lists, attributes, abbreviations, mark, insert", () => {
    const h = html("H~2~O x^2^ ==hi== ++new++\n\nTerm\n: Definition\n\n# Title {#custom .big}\n\nHTML rocks\n\n*[HTML]: HyperText Markup Language");
    expect(h).toContain("<sub>2</sub>");
    expect(h).toContain("<sup>2</sup>");
    expect(h).toContain("<mark>hi</mark>");
    expect(h).toContain("<ins>new</ins>");
    expect(h).toContain("<dt>Term</dt>");
    expect(h).toMatch(/<h1[^>]*id="custom"/);
    expect(h).toContain('<abbr title="HyperText Markup Language">HTML</abbr>');
  });
  it("math placeholders in all delimiter styles, but not for prices", () => {
    const r = renderMarkdown("Inline $e^{i\\pi}$ and \\(x\\).\n\n$$\n\\int_0^1 x\\,dx\n$$\n\n```math\na^2\n```\n\nIt costs $5 and $10.", ALL);
    expect(r.hasMath).toBe(true);
    expect(r.html.match(/class="math math-inline"/g)!.length).toBe(2);
    expect(r.html.match(/class="math math-display"/g)!.length).toBe(2);
    expect(r.html).toContain("$5 and $10");
  });
  it("code blocks keep language and title; mermaid becomes a placeholder", () => {
    const r = renderMarkdown('```ts title="a.ts"\nconst a = 1 < 2;\n```\n\n```mermaid\ngraph TD; A-->B\n```', ALL);
    expect(r.html).toContain('data-lang="ts"');
    expect(r.html).toContain('<div class="code-title">a.ts</div>');
    expect(r.html).toContain("1 &lt; 2");
    expect(r.hasMermaid).toBe(true);
    expect(r.html).toContain('class="mermaid-src"');
  });
  it("CommonMark profile adds nothing", () => {
    const h = html("| a |\n|---|\n| 1 |\n\n~~x~~ ==y== [[z]] https://e.org", PROFILES.commonmark.features);
    expect(h).not.toContain("<table");
    expect(h).not.toContain("<s>");
    expect(h).not.toContain("<mark>");
    expect(h).not.toContain("wikilink");
    expect(h).not.toContain('href="https://e.org"');
  });
  it("heading ids are GitHub-style, unique, and collected with line numbers", () => {
    const r = renderMarkdown("---\na: 1\n---\n# Hello, World!\n\n## Hello, World!\n\n## Čo je `nové`?", ALL);
    expect(r.headings.map((h) => h.id)).toEqual(["hello-world", "hello-world-1", "čo-je-nové"]);
    expect(r.headings[0]!.line).toBe(3);
    expect(r.html).toMatch(/<h1[^>]*data-line="3"/);
  });
});

describe("sanitising", () => {
  const vectors = [
    "<script>alert(1)</script>",
    '<img src=x onerror="alert(1)">',
    "[click](javascript:alert(1))",
    '<a href="javascript:alert(1)">x</a>',
    '<iframe src="https://evil.example"></iframe>',
    "<svg><script>alert(1)</script></svg>",
    "<math><mtext><table><mglyph><style><img src=x onerror=alert(1)></style></mglyph></table></mtext></math>",
    '<form action="https://evil.example"><input name=password></form>',
    '<div style="position:fixed;inset:0;background:url(https://evil.example/t.png)">overlay</div>',
    "<style>body{display:none}</style>",
    '<object data="x.swf"></object><embed src="x">',
    '<a href="data:text/html,<script>alert(1)</script>">d</a>',
    '<details open ontoggle="alert(1)">x</details>',
  ];
  it.each(vectors)("neutralises %s", (v) => {
    const h = html(v);
    expect(h).not.toMatch(/<script|onerror|ontoggle|href="\s*javascript:|<iframe|<form|<style|<object|<embed|url\(|position:\s*fixed|href="data:text\/html/i);
  });
  it("keeps harmless inline HTML and safe styles", () => {
    const h = html(
      '<p align="center"><img src="a.png" width="120"></p>\n\n<span style="color: red">red</span>\n\n<kbd>Ctrl</kbd> <details><summary>More</summary>Body</details>',
    );
    expect(h).toContain('align="center"');
    expect(h).toContain('style="color: red"');
    expect(h).toContain("<kbd>Ctrl</kbd>");
    expect(h).toContain("<summary>More</summary>");
  });
});
