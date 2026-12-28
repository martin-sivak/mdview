// @vitest-environment jsdom
// Regressions found by QA, UI and security testing before launch.
import { describe, expect, it } from "vitest";
import { renderMarkdown, sanitizeForExport } from "../../utils/md/render";
import { PROFILES, parserFor } from "../../utils/md/parser";
import { splitFrontMatter } from "../../utils/md/frontmatter";
import { stripObsidianComments, taskLineKey, toggleTaskLine } from "../../utils/md/plugins";
import { buildDocument, createSettler, findHashTarget, focusKeyOf, moveChildren, restoreFocus, revertIfRefused } from "../../utils/md/embeds";
import { inChunks } from "../../utils/md/hydrate";
import { REFERENCE } from "../../utils/md/guide";
import { findByName } from "../../utils/md/links";
import MarkdownIt from "markdown-it";
import { attrs as attrsPlugin } from "@mdit/plugin-attrs";
import { MAX_HTML_DEPTH, MAX_HTML_TAGS, MAX_TABLE_COLUMNS, inlineAttrs } from "../../utils/md/plugins";
import { basename, dirname, isImage, isMarkdown, stem } from "../../utils/md/paths";

const ALL = PROFILES.everything.features;
const GFM = PROFILES.gfm.features;
const OBS = PROFILES.obsidian.features;
const html = (src: string, f = ALL) => renderMarkdown(src, f).html;
const frag = (h: string) => {
  const d = document.createElement("div");
  d.innerHTML = h;
  return d;
};

/**
 * Linear-time check without absolute thresholds (a busy CI machine is slow
 * but not quadratic): after a warm-up, best of 5 at size n and at 2n. Linear
 * work roughly doubles; quadratic work quadruples, and the inputs are sized
 * so a quadratic regression takes far longer (seconds) than the 60 ms floor
 * that keeps short timings, where a GC pause can triple one sample, from
 * making the ratio noisy.
 */
function expectLinear(label: string, make: (n: number) => string, run: (src: string) => void, n: number) {
  const best = (src: string) => {
    let t = Infinity;
    for (let i = 0; i < 5; i++) {
      const s = performance.now();
      run(src);
      t = Math.min(t, performance.now() - s);
    }
    return t;
  };
  run(make(n));
  const t1 = best(make(n));
  const t2 = best(make(2 * n));
  expect(t2, `${label}: ${t1.toFixed(1)} ms at n, ${t2.toFixed(1)} ms at 2n`).toBeLessThan(Math.max(3 * t1, 100));
}

/** A workspace of notes for buildDocument */
function build(files: Record<string, string>, path: string, extra: { remoteImages?: boolean; images?: string[] } = {}) {
  const paths = [...Object.keys(files), ...(extra.images ?? [])];
  return buildDocument({
    html: renderMarkdown(files[path]!, ALL).html,
    features: ALL,
    noteText: (p) => files[p],
    link: { path, paths, has: (p) => paths.includes(p), urlFor: (p) => `blob:test/${p}`, remoteImages: extra.remoteImages ?? true },
  });
}

/** data-task-line of every enabled checkbox */
const taskLinesOf = (root: HTMLElement) =>
  Array.from(root.querySelectorAll<HTMLInputElement>("input[type=checkbox]")).map((c) => (c.disabled ? null : Number(c.getAttribute("data-task-line"))));

describe("1. %% comments leave code and math alone", () => {
  it("does not swallow the document from %% in inline code or math", () => {
    const h = html("Use `a %% b` for modulo.\n\n# Heading after\n\nParagraph.");
    expect(h).toContain("<code>a %% b</code>");
    expect(h).toContain("Heading after");
    expect(h).toContain("Paragraph.");
    const m = html("Mod: $x %% y$ then text", OBS);
    expect(m).toContain("x %% y");
    expect(m).toContain("then text");
  });
  it("handles double backticks, \\(…\\), unmatched backticks and prices", () => {
    expect(stripObsidianComments("``a ` %% b`` c %%gone%% d")).toBe("``a ` %% b`` c  d");
    expect(stripObsidianComments("\\(x %% y\\) %%z%%")).toBe("\\(x %% y\\) ");
    expect(stripObsidianComments("a ` b %%gone%% c")).toBe("a ` b  c");
    expect(stripObsidianComments("costs $5 %%gone%% and $6")).toBe("costs $5  and $6");
  });
  it("a ```js line inside a fence does not close it", () => {
    const src = "```\n```js\n%% kept %%\n```\n%% gone %%after";
    expect(stripObsidianComments(src)).toBe("```\n```js\n%% kept %%\n```\nafter");
  });
  it("keeps every line, so line numbers stay aligned", () => {
    const src = "a %% multi\nline\ncomment %% b\n`x %%`\n- [ ] task";
    const out = stripObsidianComments(src);
    expect(out.split("\n").length).toBe(src.split("\n").length);
    expect(out.split("\n")[4]).toBe("- [ ] task");
  });
  it("stays linear on many unmatched openers", () => {
    expectLinear(
      "unmatched openers",
      (n) => "%% " + "`a $b ".repeat(n) + " %% end",
      (src) => stripObsidianComments(src),
      20_000,
    );
    expectLinear(
      "unmatched openers outside a comment",
      (n) => "`a $b <pre ](x ".repeat(n) + " %% end %%",
      (src) => stripObsidianComments(src),
      20_000,
    );
  });
});

describe("2/3. task checkboxes toggle their own source line", () => {
  const src = [
    "---", // 0
    "title: T", // 1
    "---", // 2
    "- [ ]", // 3 no text: not a task
    "- [x]notask", // 4
    "<!-- - [ ] hidden -->", // 5
    "    - [ ] indented code", // 6
    "```", // 7
    "```js", // 8
    "- [ ] in fence", // 9
    "```", // 10
    "%% - [ ] comment %%", // 11
    "", // 12
    "- [ ] real one", // 13
    "> - [X] quoted", // 14
  ].join("\r\n");
  it("marks only rendered tasks, with lines counted in the whole file", () => {
    const root = frag(renderMarkdown(src, ALL).html);
    const lines = Array.from(root.querySelectorAll("input[type=checkbox]")).map((c) => c.getAttribute("data-task-line"));
    expect(lines).toEqual(["13", "14"]);
  });
  it("edits exactly that line, keeping CRLF and blockquote prefixes", () => {
    const out = toggleTaskLine(src, 13, true)!;
    expect(out.split("\r\n")[13]).toBe("- [x] real one");
    expect(out.split("\r\n")[9]).toBe("- [ ] in fence");
    expect(toggleTaskLine(src, 14, false)!.split("\r\n")[14]).toBe("> - [ ] quoted");
    expect(toggleTaskLine(src, 5, true)).toBeNull();
    expect(toggleTaskLine(src, 99, true)).toBeNull();
  });
  it("embedded tasks are read-only and host tasks keep their lines", () => {
    const { root } = build(
      { "host.md": "# Host\n\n![[other]]\n\n![[other#Sec]]\n\n- [ ] host task", "other.md": "- [ ] other task\n\n## Sec\n\n- [ ] sec task" },
      "host.md",
    );
    expect(taskLinesOf(root)).toEqual([null, null, null, 6]);
  });
});

describe("4. DOM-property heading ids", () => {
  it("keeps ids like title, links, forms; still blocks clobbering on img/form", () => {
    const h = html('## Title\n\n## Links\n\n## Forms\n\n## Location\n\n<img name="cookie" id="body" src="a.png">');
    for (const id of ["title", "links", "forms", "location"]) expect(h).toContain(`id="${id}"`);
    expect(h).not.toContain('name="cookie"');
    expect(h).not.toContain('id="body"');
  });
  it("exports keep them too", () => {
    expect(sanitizeForExport(html("[go](#title)\n\n## Title"))).toContain('id="title"');
  });
});

describe("5/7/8. embedded notes", () => {
  it("resolve their links and images against their own folder", () => {
    const { root, report } = build({ "host.md": "![[b]]", "sub/b.md": "![pic](pic.png)\n[sibling](c.md)", "sub/c.md": "# C" }, "host.md", {
      images: ["sub/pic.png"],
    });
    expect(root.querySelector("img")!.getAttribute("src")).toBe("blob:test/sub/pic.png");
    expect(root.querySelector(".wikiembed-box a[href='#/sub/c.md']")!.getAttribute("data-internal")).toBe("sub/c.md");
    expect(report.missingImages).toEqual([]);
    expect(report.brokenLinks).toEqual([]);
  });
  it("take a section by rendered heading: closing hashes, setext, not code", () => {
    const note = "```\n# not a heading\n```\n\n## Sec Two ##\n\nin two\n\nSetext\n------\n\nin setext\n\n# Top\n\nafter";
    const two = build({ "h.md": "![[n#Sec Two]]", "n.md": note }, "h.md").root.textContent!;
    expect(two).toContain("in two");
    expect(two).not.toContain("not a heading");
    expect(two).not.toContain("in setext");
    const set = build({ "h.md": "![[n#Setext]]", "n.md": note }, "h.md").root.textContent!;
    expect(set).toContain("in setext");
    expect(set).not.toContain("after");
  });
  it("prefix their ids and in-page links, so footnotes stay in the embed", () => {
    const { root } = build({ "h.md": "Host[^1]\n\n[^1]: host note\n\n![[n]]", "n.md": "Emb[^1]\n\n[^1]: emb note" }, "h.md");
    const box = root.querySelector(".wikiembed-box")!;
    const ref = box.querySelector<HTMLAnchorElement>("a[href^='#embed-']")!;
    const target = findHashTarget(root, ref.getAttribute("data-hash")!)!;
    expect(box.contains(target)).toBe(true);
    expect(root.querySelectorAll("[id]").length).toBe(new Set(Array.from(root.querySelectorAll("[id]")).map((e) => e.id)).size);
  });
});

describe("6/9/12/13. parser details", () => {
  it("6: a ::: line inside a code block does not close a fenced div", () => {
    const d = frag(html("::: note\n```\n:::\n```\nafter code still in div\n:::\n\noutside"));
    const div = d.querySelector(".callout")!;
    expect(div.textContent).toContain("after code still in div");
    expect(div.textContent).not.toContain("outside");
  });
  it("9: a footnote in a callout title renders, definition included", () => {
    const d = frag(html("> [!note] Title[^1]\n> body\n\n[^1]: The note."));
    expect(d.querySelector(".callout-title sup a")).not.toBeNull();
    expect(d.querySelector(".footnotes")!.textContent).toContain("The note.");
  });
  it("12: $$…$$ mid-paragraph is display math in a span", () => {
    for (const f of [ALL, OBS, PROFILES.pandoc.features]) {
      const d = frag(html("Inline $$E=mc^2$$ inline-ish.", f));
      const m = d.querySelector("p > span.math.math-display")!;
      expect(m.textContent).toBe("E=mc^2");
    }
  });
  it("13: broken YAML front matter is front matter with an error", () => {
    const s = splitFrontMatter("---\ntitle: [unclosed\nfoo: : bar\n---\n# Body");
    expect(s.frontMatter?.error).toBeTruthy();
    expect(s.body).toBe("# Body");
    expect(renderMarkdown("---\ntitle: [unclosed\nfoo: : bar\n---\n# Body", ALL).headings.map((h) => h.text)).toEqual(["Body"]);
    expect(splitFrontMatter("---\n---\n# B").frontMatter?.data).toEqual({});
    expect(splitFrontMatter("---\nSome words\n---\n").frontMatter).toBeNull();
    expect(splitFrontMatter("---\nkey:\n---\n").frontMatter?.data).toEqual({ key: null });
  });
});

describe("10. block references", () => {
  it("hide ^id and anchor the block; [[note#^id]] finds it", () => {
    const d = frag(html("A paragraph ^blk1\n\n- item one ^li1\n- two\n\n| a |\n|---|\n| 1 |\n\n^tbl", OBS));
    expect(d.textContent).not.toContain("^blk1");
    expect(d.textContent).not.toContain("^tbl");
    expect(d.querySelector("p")!.id).toBe("^blk1");
    expect(findHashTarget(d, "blk1")!.textContent).toBe("A paragraph");
    expect(findHashTarget(d, "li1")!.tagName).toBe("LI");
    expect(findHashTarget(d, "tbl")!.tagName).toBe("TABLE");
    const { root } = build({ "h.md": "![[n#^b2]]", "n.md": "first\n\nsecond ^b2\n\nthird" }, "h.md");
    expect(root.textContent).toContain("second");
    expect(root.textContent).not.toContain("third");
  });
});

describe("11. GitHub profile matches GitHub", () => {
  it("~single~ is strikethrough on GitHub, subscript in Pandoc", () => {
    expect(html("~gone~ and ~~also~~", GFM)).toMatch(/<s>gone<\/s>[\s\S]*<s>also<\/s>/);
    expect(html("H~2~O", PROFILES.pandoc.features)).toContain("<sub>2</sub>");
  });
  it("autolinks www. hosts but not bare domains", () => {
    const h = html("see www.example.com and example.org and file.md and https://x.org", GFM);
    expect(h).toContain('href="http://www.example.com"');
    expect(h).toContain('href="https://x.org"');
    expect(h).not.toContain('href="http://example.org"');
    expect(h).not.toContain('href="http://file.md"');
  });
  it("\\(…\\) is math only where the flavour has it", () => {
    expect(html("\\(x\\)", GFM)).not.toContain("math-inline");
    expect(html("\\(x\\)", ALL)).toContain("math-inline");
    expect(html("\\(x\\)", PROFILES.pandoc.features)).toContain("math-inline");
  });
});

describe("14. hydration in slices", () => {
  it("yields between slices and stops when a newer render starts", async () => {
    const items = Array.from({ length: 1000 }, (_, i) => i);
    let done = 0;
    let stop = false;
    const p = inChunks(
      items,
      () => done++,
      () => stop,
      100,
    );
    expect(done).toBe(100); // the first slice runs synchronously, then it yields
    stop = true;
    expect(await p).toBe(false);
    expect(done).toBeLessThan(1000);
    let all = 0;
    expect(await inChunks(items, () => all++, undefined, 100)).toBe(true);
    expect(all).toBe(1000);
  });
});

describe("A. nothing loads before references are resolved", () => {
  it("builds detached; the live element only receives resolved images", () => {
    const { root } = build({ "a.md": "![r](https://evil.example/t.png) ![m](pics/secret3.png) ![ok](img.png)" }, "a.md", {
      remoteImages: false,
      images: ["img.png"],
    });
    expect(root.ownerDocument).not.toBe(document);
    const live = document.createElement("div");
    let seen: string[] = [];
    Object.defineProperty(live, "innerHTML", {
      set: () => {
        throw new Error("innerHTML on the live element");
      },
    });
    const orig = live.replaceChildren.bind(live);
    live.replaceChildren = (...nodes: (Node | string)[]) => {
      const tmp = document.createElement("div");
      nodes.forEach((n) => tmp.appendChild(typeof n === "string" ? document.createTextNode(n) : n.cloneNode(true)));
      seen = Array.from(tmp.querySelectorAll("img")).map((i) => i.getAttribute("src") ?? "");
      orig(...nodes);
    };
    live.replaceChildren(...Array.from(root.childNodes));
    expect(seen).toEqual(["blob:test/img.png"]);
    expect(live.querySelector(".img-remote")).not.toBeNull();
    expect(live.querySelector(".img-missing")!.getAttribute("data-missing")).toBe("pics/secret3.png");
  });
});

describe("B/D. links and direction", () => {
  it("the guide's link example has no dead relative link", () => {
    const links = REFERENCE.find((r) => r.title === "Links")!;
    expect(links.src).not.toMatch(/\]\((?!#|https?:)[^)]+\)/);
  });
  it("blocks get dir=auto so right-to-left text is detected", () => {
    const { root } = build({ "a.md": "مرحبا بالعالم\n\n# عنوان\n\n- عنصر\n\n> [!note]\n> نص" }, "a.md");
    for (const sel of ["p", "h1", "li", ".callout-title"]) expect(root.querySelector(sel)!.getAttribute("dir"), sel).toBe("auto");
  });
});

describe("S. security", () => {
  it("S1: document classes cannot borrow the app's utility classes", () => {
    const d = frag(
      html(
        '[Session expired](https://evil.example){.fixed .inset-0 .z-50}\n\n::: {.fixed .inset-0}\nx\n:::\n\n<div class="fixed inset-0 callout-note">y</div>',
      ),
    );
    for (const el of Array.from(d.querySelectorAll("[class]"))) for (const c of Array.from(el.classList)) expect(["fixed", "inset-0", "z-50"]).not.toContain(c);
    expect(d.querySelector(".user-fixed")).not.toBeNull();
    // the renderer's own classes survive
    expect(frag(html("> [!tip]\n> x")).querySelector(".callout.callout-tip .callout-title")).not.toBeNull();
  });
  it("S2: style escapes, comments and image-set are refused", () => {
    for (const style of [
      "position:/**/fixed",
      "pos\\ition:fixed",
      "background:u\\72l(http://x)",
      "background:image-set('http://x' 1x)",
      "background:-webkit-image-set('http://x' 1x)",
      "position: absolute",
      "z-index: 9",
      "background: url(http://x)",
    ]) {
      expect(html(`<span style="${style}">s</span>`), style).not.toContain("style=");
    }
    expect(html('<span style="color: red; background: linear-gradient(red, blue)">s</span>')).toMatch(
      /style="color: red; background: linear-gradient\(red, blue\)/,
    );
  });
  it("S3: media and SVG references that would load remote content are removed", () => {
    const h = html(
      '<video poster="http://x/p.png" src="http://x/v.mp4"></video><audio src="http://x/a.mp3"></audio><picture><source srcset="http://x/s.png"></picture><table background="http://x/b.png"><tr><td background="http://x/c.png">c</td></tr></table><svg><image href="http://x/i.png"/><filter><feImage href="http://x/f.png"/></filter><use href="http://x/u.svg#a"/><rect fill="url(http://x/f.svg#g)"/></svg><a href="https://x.org" ping="http://x/ping">l</a>',
    );
    expect(h).not.toMatch(/http:\/\/x\//);
    // text attributes may mention url() harmlessly
    expect(html('<img alt="url(x) demo" src="a.png">')).toContain('alt="url(x) demo"');
  });
  it("S4: documents cannot supply the data attributes click handlers trust", () => {
    const h = html(
      '<a data-internal="x.md" data-download="secret.md" data-image="http://x/i.png" data-remote-md="http://x/a.md" data-hash="h" href="#">a</a><span data-remote-src="http://x" data-missing="m">b</span>',
    );
    for (const a of ["data-internal", "data-download", "data-image", "data-remote-md", "data-hash", "data-remote-src", "data-missing"])
      expect(h).not.toContain(a);
    expect(html("- [ ] t")).toContain("data-task-line");
  });
  it("S5: pathological fenced-div lines and other inline runs parse in linear time", () => {
    const cases: [string, (n: number) => string][] = [
      ["colon fence", (n) => ":::" + " ".repeat(n) + ":".repeat(n) + " ".repeat(n) + "x"],
      ["closing fence", (n) => "::: a\n:::" + " ".repeat(n) + "x\n:::"],
      ["[[", (n) => "[[".repeat(n)],
      ["~a", (n) => "~a ".repeat(n)],
      ["$$a", (n) => "$$a ".repeat(n)],
      ["heading <", (n) => "# " + "<".repeat(n)],
      ["#a", (n) => "#a".repeat(n)],
    ];
    // parsing only: sanitising thousands of elements under jsdom is slow but linear
    for (const [label, make] of cases) {
      expectLinear(
        label,
        make,
        (src) => {
          parserFor(ALL).render(src, { lineOffset: 0 });
          parserFor(GFM).render(src, { lineOffset: 0 });
        },
        8_000,
      );
    }
  });
});

describe("round 2", () => {
  it("1: titled admonitions and fenced-div callouts keep the outline and footnotes", () => {
    for (const src of ['# H\n\n!!! note "Adm"\n    body\n', ":::tip[Docu]\nx\n:::\n\n# H", "::: warning Custom title\nx\n:::\n\n# H"]) {
      const r = renderMarkdown(src, ALL);
      expect(
        r.headings.map((h) => h.text),
        src,
      ).toEqual(["H"]);
    }
    const d = frag(html('!!! note "Admonition[^1]"\n    body\n\nFootnote[^1]\n\n[^1]: note\n'));
    expect(d.querySelector(".callout-label")!.innerHTML).not.toContain("footnotes");
    expect(d.querySelector(".callout-label sup")).not.toBeNull();
    expect(d.querySelectorAll("section.footnotes").length).toBe(1);
    expect(d.querySelectorAll("[id=footnote1]").length).toBe(1);
    expect(frag(html("::: warning Custom *title*\nx\n:::")).querySelector(".callout-label em")!.textContent).toBe("title");
  });
  it("2/3: link destinations, URLs, indented code and raw <pre>/<code> keep %%", () => {
    expect(stripObsidianComments("[a](http://x.com/$foo) %% hidden5 %% $bar$ end")).toBe("[a](http://x.com/$foo)  $bar$ end");
    expect(stripObsidianComments("see http://x.com/%%a %%gone%% b")).toBe("see http://x.com/%%a  b");
    expect(stripObsidianComments("<https://x.org/%%> %%gone%%")).toBe("<https://x.org/%%> ");
    expect(stripObsidianComments("para\n\n    indented %% kept %% code\n\n%%gone%%x")).toBe("para\n\n    indented %% kept %% code\n\nx");
    expect(stripObsidianComments("- item\n\n    %%gone%% still item")).toBe("- item\n\n     still item");
    expect(stripObsidianComments("<pre>\na %% b\n\nc %% d\n</pre>\n<code>%%x%%</code> %%gone%%")).toBe("<pre>\na %% b\n\nc %% d\n</pre>\n<code>%%x%%</code> ");
  });
  it("4: a stale line number finds the task by its text", () => {
    const src = "- [ ] new one\n- [ ] alpha\n- [ ] beta **bold**";
    // the preview still had alpha on line 0 and beta on line 1
    expect(toggleTaskLine(src, 0, true, taskLineKey("- [ ] alpha"))).toBe("- [ ] new one\n- [x] alpha\n- [ ] beta **bold**");
    expect(toggleTaskLine(src, 1, true, taskLineKey("- [x] beta **bold**"))).toBe("- [ ] new one\n- [ ] alpha\n- [x] beta **bold**");
    expect(toggleTaskLine(src, 0, true, taskLineKey("- [ ] gone"))).toBeNull();
  });
  it("5/6: missing sections say so; sections keep their footnotes and list", () => {
    const files = { "h.md": "![[b#^nope]]\n\n![[b#Missing heading]]", "b.md": "# B\n\ntext" };
    const t = build(files, "h.md").root.textContent!;
    expect(t).toContain("Unable to find section “^nope” in b");
    expect(t).toContain("Unable to find section “Missing heading” in b");
    expect(t).not.toContain("text");
    const { root } = build({ "h.md": "![[n#Sec]]\n\n![[n#^li]]", "n.md": "## Sec\n\nclaim[^1]\n\n## Other\n\n3. a\n4. b ^li\n\n[^1]: the source" }, "h.md");
    const boxes = root.querySelectorAll(".wikiembed-box");
    const ref = boxes[0]!.querySelector<HTMLAnchorElement>("sup a")!;
    expect(boxes[0]!.contains(findHashTarget(root, ref.getAttribute("data-hash")!))).toBe(true);
    expect(boxes[0]!.textContent).toContain("the source");
    const ol = boxes[1]!.querySelector("ol")!;
    expect(ol.getAttribute("start")).toBe("4");
    expect(ol.querySelector("li")!.textContent!.trim()).toBe("b");
  });
  it("7: [[#Local]] is labelled without a page separator", () => {
    expect(frag(html("[[#Local]]", OBS)).querySelector("a")!.textContent).toBe("Local");
  });
  it("8: single tildes pair with the nearest opener; ~~~ stays; bare emails link", () => {
    const d = frag(html("~5 to ~10 min ~x ~ y~", GFM));
    expect(d.querySelectorAll("s").length).toBe(1);
    expect(d.querySelector("s")!.textContent).toBe("x ~ y");
    expect(frag(html("~~~c~~~", GFM)).querySelector("s")).toBeNull();
    expect(html("mail user@example.com", GFM)).toContain('href="mailto:user@example.com"');
  });
  it("UI A: images outside links can be reached by keyboard", () => {
    const { root } = build({ "a.md": "![x](i.png) [![y](i.png)](https://x.org)" }, "a.md", { images: ["i.png"] });
    const imgs = root.querySelectorAll("img");
    expect(imgs[0]!.getAttribute("tabindex")).toBe("0");
    expect(imgs[1]!.hasAttribute("tabindex")).toBe(false);
  });
});

describe("round 2 security", () => {
  it("F1: unclosed math openers parse in linear time", () => {
    // each size runs several times in a row on equal-length sources, which is
    // what made source-comparing memos quadratic
    for (const s of ["\\(", "\\[", "$", "$$", "\\(a$", "$$a$", "a$$ $", "\\)\\(", "\\[\n", "$$\n"]) {
      expectLinear(
        JSON.stringify(s),
        (n) => s.repeat(Math.ceil(n / s.length)),
        (src) => parserFor(ALL).render(src, { lineOffset: 0 }),
        40_000,
      );
    }
    expect(html("\\(x\\) and \\\\(y\\)")).toMatch(/math-inline">x<[\s\S]*\\\(y\\\)|math-inline">x</);
  });
  it("F2: self-embeds, embed count and embedded bytes are bounded", () => {
    // a note embedding itself is a link, not a recursion
    const self = build({ "a.md": "![[a]]\n\n".repeat(300) }, "a.md").root;
    expect(self.querySelector(".wikiembed-box")).toBeNull();
    expect(self.querySelectorAll("a[data-wikilink='a']").length).toBe(300);
    // at most 50 embeds; the rest are links saying why
    const many = build({ "h.md": "![[n]]\n\n".repeat(60), "n.md": "small" }, "h.md").root;
    expect(many.querySelectorAll(".wikiembed-box").length).toBe(50);
    expect(many.querySelectorAll("a[title^='Too many embeds']").length).toBe(10);
    // at most 2 MB of embedded source: a 1.1 MB note fits once (one code block, so the DOM stays small)
    const big = build({ "h.md": "![[zbig]]\n\n![[zbig]]", "zbig.md": "```\n" + "x".repeat(1_100_000) + "\n```" }, "h.md").root;
    expect(big.querySelectorAll(".wikiembed-box").length).toBe(1);
    expect(big.querySelector("a[title^='Too many embeds']")).not.toBeNull();
  });
  it("F5: a malformed escape in a link does not blank the document", () => {
    const { root } = build({ "a.md": "[x](#%E0%A4%A) after" }, "a.md");
    expect(root.textContent).toContain("after");
  });
  it("popover and invoker attributes are removed", () => {
    const h = html('<div popover id="p">x</div><span popovertarget="p" commandfor="p" command="show-popover" interestfor="p">y</span>');
    for (const a of ["popover", "commandfor", "command=", "interestfor"]) expect(h).not.toContain(a);
  });
});

describe("round 3", () => {
  it("1: embeds bring their math, code and diagrams into the enhancement pass", () => {
    const { enhance } = build({ "a.md": "# Host\n\n![[b]]", "b.md": "$x^2$\n\n```js\nx\n```\n\n```mermaid\ngraph TD; A-->B\n```" }, "a.md");
    expect(enhance).toEqual({ code: true, math: true, mermaid: true });
    expect(build({ "a.md": "# Plain" }, "a.md").enhance).toEqual({ code: false, math: false, mermaid: false });
  });
  it("2: tasks in definition lists, footnote definitions and quotes in lists toggle", () => {
    const cases: [string, string][] = [
      ["Term\n:   - [ ] task in dd", "Term\n:   - [x] task in dd"],
      ["Text[^1]\n\n[^1]: - [ ] task on def line", "Text[^1]\n\n[^1]: - [x] task on def line"],
      ["- > - [ ] quote in list", "- > - [x] quote in list"],
    ];
    for (const [src, want] of cases) {
      const box = frag(renderMarkdown(src, ALL).html).querySelector<HTMLInputElement>("input[data-task-line]");
      expect(box, src).not.toBeNull();
      expect(toggleTaskLine(src, Number(box!.getAttribute("data-task-line")), true, box!.getAttribute("data-task-key")!), src).toBe(want);
    }
    expect(toggleTaskLine("[^1]: not a task", 0, true)).toBeNull();
    expect(toggleTaskLine(" ".repeat(100_000) + "x", 0, true)).toBeNull();
  });
  it("2: a refused toggle puts the checkbox back", async () => {
    const box = document.createElement("input");
    box.type = "checkbox";
    document.body.appendChild(box);
    box.checked = true; // the click flipped it
    revertIfRefused(box, true, () => true);
    await new Promise((r) => setTimeout(r, 5));
    expect(box.checked).toBe(false);
    box.checked = true;
    revertIfRefused(box, true, () => false); // re-rendered: accepted
    await new Promise((r) => setTimeout(r, 5));
    expect(box.checked).toBe(true);
  });
});

describe("round 3 security", () => {
  it("N3: moving 150k nodes does not overflow the stack (a spread of that many does in V8)", () => {
    const from = document.createElement("div");
    for (let i = 0; i < 150_000; i++) from.appendChild(document.createTextNode("a"));
    const live = document.createElement("div");
    const frag = document.createDocumentFragment();
    moveChildren(from, frag);
    live.replaceChildren(frag);
    expect(live.childNodes.length).toBe(150_000);
    expect(from.childNodes.length).toBe(0);
  });
  it("N3: a document and a 1 MB embedded note go through buildDocument and into the page", () => {
    const { root } = build({ "h.md": "a\n\n".repeat(2_000) + "![[n]]", "n.md": "```\n" + "b".repeat(1_000_000) + "\n```\n\nend" }, "h.md");
    const live = document.createElement("div");
    const frag = document.createDocumentFragment();
    moveChildren(root, frag);
    live.replaceChildren(frag);
    expect(live.querySelectorAll(":scope > p").length).toBe(2_000);
    const box = live.querySelector(".wikiembed-box")!;
    expect(box.querySelector("code")!.textContent!.length).toBe(1_000_001);
    expect(box.textContent).toContain("end");
  });
});

describe("round 4", () => {
  const mount = (files: Record<string, string>, path: string, images: string[] = []) => {
    const live = document.createElement("div");
    document.body.appendChild(live);
    const render = (f: Record<string, string>, imgs = images) => {
      const key = focusKeyOf(document.activeElement, live);
      const frag = document.createDocumentFragment();
      moveChildren(build(f, path, { images: imgs }).root, frag);
      live.replaceChildren(frag);
      return key ? restoreFocus(live, key) : false;
    };
    render(files);
    return { live, render };
  };
  it("a focused task checkbox keeps focus through the re-render a toggle causes", () => {
    const src = "- [ ] one\n- [ ] two\n- [ ] three";
    const { live, render } = mount({ "a.md": src }, "a.md");
    live.querySelectorAll<HTMLInputElement>("input")[1]!.focus();
    expect(render({ "a.md": toggleTaskLine(src, 1, true)! })).toBe(true);
    const active = document.activeElement as HTMLInputElement;
    expect(active.getAttribute("data-task-line")).toBe("1");
    expect(active.checked).toBe(true);
    expect(live.contains(active)).toBe(true);
    // lines moved (a line typed above): found by its text
    expect(render({ "a.md": "intro\n\n" + src })).toBe(true);
    expect((document.activeElement as HTMLElement).closest("label")!.textContent!.trim()).toBe("two");
    live.remove();
  });
  it("an image slot that gets its image hands focus to the image", () => {
    const { live, render } = mount({ "a.md": "![pic](p.png)" }, "a.md");
    const slot = live.querySelector<HTMLElement>(".img-missing")!;
    slot.focus();
    expect(render({ "a.md": "![pic](p.png)" }, ["p.png"])).toBe(true);
    expect((document.activeElement as HTMLElement).tagName).toBe("IMG");
    live.remove();
  });
});

describe("round 4 tasks", () => {
  /** Click every checkbox of a fresh render in turn: each must check its own line */
  const clickAll = (src: string, f = ALL) => {
    const boxes = Array.from(frag(renderMarkdown(src, f).html).querySelectorAll<HTMLInputElement>("input[data-task-line]"));
    expect(boxes.length, src).toBeGreaterThan(0);
    for (const b of boxes) {
      const line = Number(b.getAttribute("data-task-line"));
      const out = toggleTaskLine(src, line, true, b.getAttribute("data-task-key")!);
      expect(out, src).not.toBeNull();
      expect(out!.split("\n")[line], src).toMatch(/\[x\]/);
    }
  };
  it.each([
    "- [ ] buy milk\n  and eggs",
    "> - [ ] wrapped\n>   in quote",
    "- [ ] lazy\ncontinuation",
    "- [ ] a  \n  second",
    "- [ ] a $x$",
    "- [ ] \\(x\\)",
    "- [ ] $$y$$",
    "- [ ] ![img](x.png)",
    "- [ ] ![[pic.png]]",
    '- [ ] <img alt="pic" src="x.png">',
    "- [ ] see[^note]\n\n[^note]: n",
    "- [ ] caf&eacute;",
    "---\ntitle: t\n---\n- [ ] after front matter %% note %%",
  ])("toggles %j in a fresh render", (src) => clickAll(src));
  it("stale previews: lines added or removed above, renamed tasks, duplicates", () => {
    const before = "- [ ] alpha\n- [ ] beta";
    const box = frag(renderMarkdown(before, ALL).html).querySelectorAll<HTMLInputElement>("input")[1]!;
    const key = box.getAttribute("data-task-key")!;
    expect(toggleTaskLine("new\n\n" + before, 1, true, key)).toBe("new\n\n- [ ] alpha\n- [x] beta");
    expect(toggleTaskLine("- [ ] beta", 1, true, key)).toBe("- [x] beta");
    expect(toggleTaskLine("- [ ] alpha\n- [ ] beta renamed", 1, true, key)).toBeNull();
    // identical tasks: the one nearest the clicked line
    expect(toggleTaskLine("- [ ] beta\nx\nx\nx\n- [ ] beta", 3, true, key)).toBe("- [ ] beta\nx\nx\nx\n- [x] beta");
  });
  it("embedded checkboxes stay disabled and carry no line", () => {
    const { root } = build({ "h.md": "![[n]]\n\n- [ ] host", "n.md": "- [ ] embedded" }, "h.md");
    const boxes = root.querySelectorAll<HTMLInputElement>("input");
    expect(boxes[0]!.disabled).toBe(true);
    expect(boxes[0]!.hasAttribute("data-task-line")).toBe(false);
    expect(boxes[1]!.disabled).toBe(false);
  });
});

describe("round 5", () => {
  const boxes = (src: string) => Array.from(frag(renderMarkdown(src, ALL).html).querySelectorAll<HTMLInputElement>("input"));
  it("a stale click on one of two identical tasks reaches the one in the old state", () => {
    const before = "- [ ] same\n- [x] same";
    const second = boxes(before)[1]!;
    const key = second.getAttribute("data-task-key")!;
    // "Intro" typed above; the preview still says line 1
    expect(toggleTaskLine("Intro\n" + before, Number(second.getAttribute("data-task-line")), false, key)).toBe("Intro\n- [ ] same\n- [ ] same");
    // the reverse: ticking the first with a stale preview
    const first = boxes("- [ ] same\n- [x] same")[0]!;
    expect(toggleTaskLine("Intro\nmore\n- [x] same\n- [ ] same", 0, true, first.getAttribute("data-task-key")!)).toBe("Intro\nmore\n- [x] same\n- [x] same");
    // nothing left in the old state: refused, so the toast shows
    expect(toggleTaskLine("- [x] same\n- [x] same", 0, true, key)).toBeNull();
  });
  it("a task that only appears once a %% comment is removed is read-only", () => {
    const { root } = build({ "a.md": "%% start\nend %% - [ ] after comment\n\n- [ ] normal" }, "a.md");
    const all = Array.from(root.querySelectorAll<HTMLInputElement>("input"));
    const after = all.find((b) => b.closest("li")!.textContent!.includes("after comment"))!;
    expect(after.disabled).toBe(true);
    expect(after.hasAttribute("data-task-line")).toBe(false);
    const normal = all.find((b) => b.closest("li")!.textContent!.includes("normal"))!;
    expect(normal.disabled).toBe(false);
    expect(normal.getAttribute("data-task-key")).toBeTruthy();
  });
});

describe("round 7: waiting for a complete render", () => {
  /** A stand-in for DocView: each render hydrates asynchronously and is cancelled by a newer one */
  function fakeView() {
    const renders = createSettler();
    const hydrations: (() => void)[] = [];
    let shown = "";
    const render = (text: string) => {
      const run = renders.start();
      queueMicrotask(async () => {
        shown = `${text} (raw)`;
        await new Promise<void>((r) => hydrations.push(r)); // math / mermaid
        if (run !== renders.latest) return; // superseded: never finishes
        shown = `${text} (hydrated)`;
        renders.finish(run);
      });
    };
    return { renders, render, hydrations, shown: () => shown };
  }
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it("resolves only after the current render's async hydration finishes", async () => {
    const v = fakeView();
    v.render("a");
    let done = false;
    void v.renders.whenSettled().then(() => (done = true));
    await tick();
    expect(done).toBe(false);
    expect(v.shown()).toBe("a (raw)");
    v.hydrations.shift()!();
    await tick();
    expect(done).toBe(true);
    expect(v.shown()).toBe("a (hydrated)");
    // nothing pending: resolves at once
    await v.renders.whenSettled();
  });
  it("follows a newer render instead of resolving with a stale DOM", async () => {
    const v = fakeView();
    v.render("old");
    let seen = "";
    void v.renders.whenSettled().then(() => (seen = v.shown()));
    await tick();
    v.render("new"); // typed while the old one was hydrating
    await tick();
    v.hydrations.shift()!(); // the old hydration ends: superseded, not settled
    await tick();
    expect(seen).toBe("");
    v.hydrations.shift()!();
    await tick();
    expect(seen).toBe("new (hydrated)");
  });
  it("a wait that starts before the scheduled render runs still covers it", async () => {
    const v = fakeView();
    v.render("scheduled"); // start() runs now, the render itself later
    let done = false;
    void v.renders.whenSettled().then(() => (done = true));
    await tick();
    expect(done).toBe(false);
    v.hydrations.shift()!();
    await tick();
    expect(done).toBe(true);
  });
});

describe("round 7 security: token rules stay linear (N7)", () => {
  const parse = (src: string) => parserFor(ALL).render(src, { lineOffset: 0 });
  const shapes: [string, (n: number) => string, number][] = [
    ["lone ^ids", (n) => "^x\n\n".repeat(n), 20000],
    ["^ids after a list", (n) => "- a\n".repeat(n) + "\n" + "^x\n\n".repeat(n), 5000],
    ["marker-only callouts", (n) => "> [!note]\n\n".repeat(n), 10000],
    ["titled callouts", (n) => "> [!tip] T\n\n".repeat(n), 5000],
    ["bare domains", (n) => "a.com ".repeat(n), 20000],
  ];
  for (const [label, make, n] of shapes) it(`${label} parse in linear time`, () => expectLinear(label, make, parse, n), 60000);

  // the tester's exact payloads (caret400/800, walk320, callout880, fuzzy480)
  const fixtures: [string, string][] = [
    ["caret400", "^x\n\n".repeat(100000)],
    ["caret800", "^x\n\n".repeat(200000)],
    ["walk320", "- a\n".repeat(40000) + "\n" + "^x\n\n".repeat(40000)],
    ["callout880", "> [!note]\n\n".repeat(80000)],
    ["fuzzy480", "a.com ".repeat(80000)],
  ];
  // about a second on an idle machine; measured against plain paragraphs of the
  // same size so a busy machine doesn't fail it (quadratic was minutes)
  const timed = (src: string) => {
    const s = performance.now();
    parse(src);
    return performance.now() - s;
  };
  for (const [name, src] of fixtures)
    it(`${name} parses about as fast as plain text`, () => {
      const plain = timed("ab\n\n".repeat(src.length / 4));
      const t = timed(src);
      expect(t, `${name}: ${t.toFixed(0)} ms, plain ${plain.toFixed(0)} ms`).toBeLessThan(Math.max(4 * plain, 1000));
    }, 60000);

  it("keeps block-ref, callout and linkify output", () => {
    const html = (s: string) => renderMarkdown(s, ALL).html;
    // first block in a container has no previous sibling: the id stays on its paragraph
    expect(html("> ^q")).toMatch(/<p[^>]* id="\^q"[^>]*><\/p>/);
    expect(html("- a\n\n  ^in\n- b")).toMatch(/<p[^>]* id="\^in"[^>]*>a<\/p>/);
    expect(html("para\n\n^p")).toMatch(/<p[^>]* id="\^p"[^>]*>para<\/p>/);
    expect(html("- a\n- b\n\n^l")).toMatch(/<ul[^>]* id="\^l"/);
    expect(html("> [!tip] Title\n\n- x\n  > [!warning]\n  > body")).toMatch(/callout-tip[\s\S]*Title[\s\S]*callout-warning[\s\S]*body/);
    const h = html("x a.com www.b.org https://c.net d@e.io f.io");
    expect(h).toContain('href="http://www.b.org"');
    expect(h).toContain('href="https://c.net"');
    expect(h).toContain('href="mailto:d@e.io"');
    expect(h).not.toMatch(/href="[^"]*a\.com/);
    expect(h).not.toMatch(/href="[^"]*f\.io/);
  });
});

describe("round 8: ^ids on custom-rendered blocks, linkify tails", () => {
  const note =
    "```js\nlet a = 1\n```\n^code1\n\n$$\nx^2\n$$\n\n^m1\n\n```mermaid\ngraph TD; A-->B\n```\n\n^mm1\n\n> [!tip] Tips\n> body\n\n^co1\n\n" +
    '!!! note "Adm"\n    inside\n\n^ad1\n\n::: warning Careful\nwarn\n:::\n\n^fd1\n\n::: aside\nplain\n:::\n\n^fd3\n\n    indented\n\n^ic1';

  it("puts a standalone ^id on code, math, mermaid, callout, admonition and fenced-div wrappers", () => {
    const d = frag(renderMarkdown(note, ALL).html);
    const at = (id: string) => d.querySelector(`[id="${id}"]`);
    expect(at("^code1")?.className).toBe("code-block");
    expect(at("^m1")?.className).toBe("math math-display");
    expect(at("^mm1")?.className).toBe("mermaid-block");
    expect(at("^co1")?.className).toBe("callout callout-tip");
    expect(at("^ad1")?.className).toBe("callout callout-note");
    expect(at("^fd1")?.className).toBe("callout callout-warning");
    expect(at("^fd3")?.className).toBe("fenced-div user-aside");
    expect(at("^ic1")?.className).toBe("code-block");
    expect(d.textContent).not.toMatch(/\^(?:code1|m1|mm1|co1|ad1|fd1|fd3|ic1)/);
  });

  it("embeds the whole block for ![[note#^id]], ready to hydrate", () => {
    const ids = ["code1", "m1", "mm1", "co1", "ad1", "fd1"];
    const { root, enhance } = build({ "h.md": ids.map((x) => `![[b#^${x}]]`).join("\n\n"), "b.md": note }, "h.md");
    expect(root.textContent).not.toContain("Unable to find section");
    const boxes = Array.from(root.querySelectorAll(".wikiembed-box"));
    expect(boxes.map((b) => b.children[1]?.className)).toEqual([
      "code-block",
      "math math-display",
      "mermaid-block",
      "callout callout-tip",
      "callout callout-note",
      "callout callout-warning",
    ]);
    expect(boxes[0]!.querySelector("code.language-js")?.textContent).toContain("let a = 1");
    expect(boxes[3]!.querySelector(".callout-label")?.textContent).toBe("Tips");
    expect(boxes[3]!.querySelector(".callout-body")?.textContent).toContain("body");
    expect(enhance).toEqual({ code: true, math: true, mermaid: true });
  });

  it("a [[note#^id]] link to such a block finds its target", () => {
    const d = frag(renderMarkdown(note, ALL).html);
    expect(findHashTarget(d, "co1")?.className).toBe("callout callout-tip");
  });

  it("never replaces a block's own id; the standalone line stays text", () => {
    const d = frag(renderMarkdown("multi ^a ^b\n\n^orphan-start", ALL).html);
    expect(d.querySelector("p")!.id).toBe("^b");
    expect(d.querySelectorAll("p")[1]!.textContent).toBe("^orphan-start");
    const f = frag(renderMarkdown("::: {#own .x}\nown\n:::\n\n^fd2", ALL).html);
    expect(f.querySelector(".fenced-div")!.id).toBe("own");
    expect(f.querySelectorAll("p")[1]!.textContent).toBe("^fd2");
    // a block without an id still takes it
    expect(frag(renderMarkdown("plain\n\n^p1", ALL).html).querySelector("p")!.id).toBe("^p1");
  });

  for (const [name, f] of [
    ["GitHub", PROFILES.gfm.features],
    ["Everything", ALL],
  ] as const) {
    it(`${name}: closing ~ markers are not part of a bare link`, () => {
      expect(renderMarkdown("~~https://s.com~~", f).html).toContain('<s><a href="https://s.com">https://s.com</a></s>');
      expect(renderMarkdown("x https://t.com~ y", f).html).toContain('<a href="https://t.com">https://t.com</a>~ y');
      expect(renderMarkdown("https://q.com/?a=b&c=d", f).html).toContain('href="https://q.com/?a=b&amp;c=d"');
    });
  }
  it("Everything: closing == markers are not part of a bare link", () => {
    expect(renderMarkdown("==https://m.com==", ALL).html).toContain('<mark><a href="https://m.com">https://m.com</a></mark>');
    expect(renderMarkdown("~~https://s.com~~ and ==https://m.com==", ALL).html).toMatch(
      /<s><a href="https:\/\/s\.com">[^<]*<\/a><\/s> and <mark><a href="https:\/\/m\.com">/,
    );
  });
  it("a single trailing = stays in the URL in every profile", () => {
    for (const f of [PROFILES.gfm.features, ALL]) {
      expect(renderMarkdown("https://q.com/?a=", f).html).toContain('<a href="https://q.com/?a=">https://q.com/?a=</a>');
      expect(renderMarkdown("https://q.com/t/QQ=", f).html).toContain('href="https://q.com/t/QQ="');
    }
    // GitHub has no ==mark==, so even a run stays
    expect(renderMarkdown("https://b.com/x==", PROFILES.gfm.features).html).toContain('href="https://b.com/x=="');
  });
  it("Everything: a trailing == run is trimmed (the accepted cost of ==mark==)", () => {
    expect(renderMarkdown("https://b.com/x==", ALL).html).toContain('<a href="https://b.com/x">https://b.com/x</a>==');
  });
});

describe("round 8 security: wiki-link lookup by name", () => {
  /** findByName before the index: a scan of every path, kept as the reference */
  function oldFindByName(name: string, from: string, paths: string[], wantImage: boolean): string | undefined {
    const target = name.replace(/\\/g, "/").replace(/^\/+/, "");
    const lower = target.toLowerCase();
    const ok = (p: string) => (wantImage ? isImage(p) || !isMarkdown(p) : isMarkdown(p));
    const hasExt = /\.[a-z0-9]+$/i.test(basename(target)) && (wantImage || isMarkdown(target));
    const candidates = paths.filter((p) => {
      if (!ok(p)) return false;
      const pl = p.toLowerCase();
      const key = hasExt ? pl : pl.replace(/\.[^/.]+$/, "");
      return key === lower || key.endsWith("/" + lower);
    });
    if (candidates.length === 0)
      for (const p of paths.filter((p) => ok(p) && (hasExt ? basename(p) : stem(p)).toLowerCase() === basename(lower))) candidates.push(p);
    if (candidates.length <= 1) return candidates[0];
    const dir = dirname(from);
    const near = candidates.find((p) => dirname(p) === dir);
    return near ?? [...candidates].sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))[0];
  }

  const paths = [
    "Note.md",
    "a/Note.md",
    "a/b/Note.md",
    "b/note.MD",
    "a/b/c/Deep Note.md",
    "v1.2 notes.md",
    "x/v1.2 notes.md",
    "img/pic.png",
    "a/pic.png",
    "pic.PNG",
    "docs/file.pdf",
    "a/a/a.md",
    "a/a.md",
    "a.md",
    "Z/a.markdown",
    "dup/x.md",
    "dup/x.md",
    "index.md",
    "p/index.md",
    "q/index.md",
    "r/s/index.md",
    "a/Note.txt",
    ".md",
    "a/.hidden.md",
  ];
  const names = [
    "Note",
    "note",
    "Note.md",
    "a/Note",
    "b/Note",
    "a/b/Note",
    "/a/Note",
    "a\\Note",
    "NOTE.MD",
    "Deep Note",
    "c/Deep Note",
    "v1.2 notes",
    "v1.2 notes.md",
    "pic.png",
    "a/pic.png",
    "PIC.png",
    "pic",
    "file.pdf",
    "file",
    "a",
    "a/a",
    "a.md",
    "a/a/a",
    "x",
    "dup/x",
    "index",
    "s/index",
    "missing",
    "Note.txt",
    "a/Note.txt",
    ".md",
    ".hidden",
    "",
    "b/",
    "Z/a",
  ];
  const froms = ["h.md", "a/h.md", "a/b/h.md", "b/h.md", "p/h.md", "q/h.md", "r/s/h.md", "nowhere/deep/h.md"];

  it("gives the same answers as the old scan", () => {
    for (const name of names)
      for (const from of froms)
        for (const img of [false, true])
          expect(findByName(name, from, paths, img), `${name} from ${from} img=${img}`).toBe(oldFindByName(name, from, paths, img));
  });

  it("notices a new path list", () => {
    const list = ["a/X.md"];
    expect(findByName("X", "h.md", list, false)).toBe("a/X.md");
    expect(findByName("X", "h.md", ["X.md", "a/X.md"], false)).toBe("X.md");
    list.push("b/Y.md");
    expect(findByName("Y", "h.md", list, false)).toBe("b/Y.md");
  });

  const workspace = (files: number) => Array.from({ length: files }, (_, i) => `f${i % 50}/n${i}.md`);
  it("5k files × 20k links resolve in linear time", () => {
    // files and links grow together: the old scan was links × files
    expectLinear(
      "findByName",
      (n) => String(n),
      (src) => {
        const n = Number(src);
        const ws = workspace(n / 4);
        for (let i = 0; i < n; i++) findByName(`n${(i * 7) % (n / 4)}`, "h.md", ws, false);
      },
      10000,
    );
  }, 60000);
  it("20k wiki links: a 5k-file workspace costs no more than an empty one", () => {
    const doc = Array.from({ length: 20000 }, (_, i) => `[[n${i % 5000}]] ![[n${i % 5000}.png]]`).join("\n");
    const html = renderMarkdown(doc, ALL).html;
    const time = (ws: string[]) => {
      const s = performance.now();
      buildDocument({
        html,
        features: ALL,
        noteText: () => undefined,
        link: { path: "h.md", paths: ws, has: () => false, urlFor: () => undefined, remoteImages: false },
      });
      return performance.now() - s;
    };
    const empty = time([]);
    // the DOM work is the same either way; the old scan added links × files on top
    expect(time(workspace(5000))).toBeLessThan(1.5 * empty + 300);
  }, 60000);
});

describe("round 8 sweep: inline attrs in linear time", () => {
  const RULES = ["heading", "fence", "table", "list", "block", "hr"] as const;
  const oldMd = new MarkdownIt({ html: true, linkify: true }).use(attrsPlugin, { rule: [...RULES, "inline"] });
  const newMd = new MarkdownIt({ html: true, linkify: true }).use(attrsPlugin, { rule: [...RULES] }).use(inlineAttrs);
  const cases = [
    "*a*{.c}",
    "**b**{#x .y}",
    "`code`{.c}",
    "![alt](p.png){width=50 .r}",
    "[a](u){.c target=_blank}",
    "[a]{.c}",
    "*a*{.c} rest",
    "*a*{.c}{.d}",
    "`a`{.c}{.d} t",
    "`a`{.c}",
    "**a *b*{.i}**{.s}",
    "x *a*{ .c } y",
    "*a*{.}",
    "*a*{#}",
    "*a*{}",
    '*a*{title="x}y"}',
    '*a*{title="q \\" z"} t',
    "*a*{.c}}",
    "*a* {.c}",
    "# Head *x*{.e} {#h}",
    "para *a*{.c}\n{.p}",
    "- *i*{.c}\n- `j`{.d}",
    "| *a*{.c} |\n|---|\n| `b`{.d} |",
    "*a*{onclick=alert(1)}",
    "[l](u){href=javascript:alert(1)}",
    "~~s~~{.c} ==m==",
    "<b>h</b>{.c}",
    "![a](b)![c](d){.e}",
    "*a*{.c}\n\n**b**{.d}",
    "`a``b`{.c}",
    "*a*\n{.c}",
    "text {.c} *a*{.d} end",
    "***a***{.c}",
    "_a_{data-x=1}",
    "*a*{.c} *b*{.d} *c*{.e}",
  ];
  it("renders exactly as the plugin's inline rule did", () => {
    for (const c of cases) expect(newMd.render(c), c).toBe(oldMd.render(c));
  });
  it("matches on generated mixes", () => {
    const parts = ["*a*", "**b**", "`c`", "![i](p)", "[l](u)", "{.x}", "{#y}", "{k=v}", '{t="a}b"}', " ", "t", "\n", "_e_", "{.z}{.w}", "}", "{"];
    let seed = 7;
    const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % parts.length;
    for (let i = 0; i < 2000; i++) {
      const src = Array.from({ length: 1 + (i % 12) }, () => parts[rnd()]).join("");
      expect(newMd.render(src), JSON.stringify(src)).toBe(oldMd.render(src));
    }
  });
  const parse = (src: string) => parserFor(ALL).render(src, { lineOffset: 0 });
  for (const unit of ["*a*{.c} ", "`a`{.c} ", "**a**{.c} ", "[a](u){.c} "])
    it(`${JSON.stringify(unit)} paragraphs parse in linear time`, () => expectLinear(unit, (n) => unit.repeat(n), parse, 5000), 60000);
  it("a 200 KB *a*{.c} paragraph parses in under a second", () => {
    const src = "*a*{.c} ".repeat(25000);
    const s = performance.now();
    const h = parse(src);
    expect(performance.now() - s).toBeLessThan(1000);
    expect(h.split('<em class="c">').length - 1).toBe(25000);
  }, 30000);
});

describe("round 8 sweep: tables and raw HTML the browser chokes on", () => {
  const table = (cols: number, rows: string[] = []) =>
    "| " + Array.from({ length: cols }, (_, i) => `h${i}`).join(" | ") + " |\n|" + "-|".repeat(cols) + "\n" + rows.map((r) => r + "\n").join("");

  it("shows the first 1000 columns and says how many more there are", () => {
    const d = frag(renderMarkdown(table(1003, ["| a | b |", "| " + "x | ".repeat(1002)]), ALL).html);
    const rows = Array.from(d.querySelectorAll("tr"));
    expect(rows[0]!.children).toHaveLength(MAX_TABLE_COLUMNS + 1);
    expect(rows[0]!.lastElementChild!.textContent).toBe("…3 more columns");
    expect(rows[0]!.lastElementChild!.className).toBe("table-more");
    expect(rows[0]!.children[999]!.textContent).toBe("h999");
    // body rows are as wide as the header, then cut the same way
    expect(rows[1]!.children).toHaveLength(MAX_TABLE_COLUMNS + 1);
    expect(rows[2]!.lastElementChild!.textContent).toBe("…3 more columns");
  });
  it("leaves a 1000-column table whole", () => {
    const d = frag(renderMarkdown(table(1000, ["| a |"]), ALL).html);
    expect(d.querySelector("tr")!.children).toHaveLength(1000);
    expect(d.querySelector(".table-more")).toBeNull();
  });
  it("a 400 KB header row renders quickly", () => {
    const src = "| " + "a | ".repeat(100000) + "\n|" + "-|".repeat(100000) + "\n";
    const s = performance.now();
    const h = renderMarkdown(src, ALL).html;
    expect(performance.now() - s).toBeLessThan(2000);
    expect(h).toContain("…99,000 more columns");
  }, 30000);
  it("tables of growing width render in linear time", () => {
    expectLinear(
      "wide table",
      (n) => "| " + "a | ".repeat(n) + "\n|" + "-|".repeat(n) + "\n",
      (s) => renderMarkdown(s, ALL),
      20000,
    );
  }, 60000);

  it("raw HTML past the depth limit shows as text", () => {
    const n = 2000;
    const raw = parserFor(ALL).render("<div>\n\n".repeat(n), { lineOffset: 0 });
    expect(raw.split("<div>\n").length - 1).toBe(MAX_HTML_DEPTH);
    expect(raw.split("<p>&lt;div&gt;</p>").length - 1).toBe(n - MAX_HTML_DEPTH);
    // inline raw HTML counts too
    const inline = parserFor(ALL).render("x " + "<span>".repeat(300) + "y", { lineOffset: 0 });
    // the paragraph around them counts too (as markers for markdown's own elements)
    const spans = inline.split("<span>").length - 1;
    expect(spans).toBeLessThanOrEqual(MAX_HTML_DEPTH);
    expect(spans).toBeGreaterThanOrEqual(MAX_HTML_DEPTH - 4);
    expect(inline).toContain("&lt;span&gt;");
  });
  it("closed, void and self-closing tags don't count toward the limit", () => {
    const ok = "<div>\n<br>\n<img src=a.png>\n<x-y/>\n<p>p\n<li>l\n</div>\n\n".repeat(1000) + "<section>\n\nlast\n\n</section>";
    const raw = parserFor(ALL).render(ok, { lineOffset: 0 });
    expect(raw).not.toContain("&lt;");
    expect(raw).toContain("<section>");
  });
  it("57k unclosed divs (400 KB) parse quickly, in linear time", () => {
    const parse = (s: string) => parserFor(ALL).render(s, { lineOffset: 0 });
    const s = performance.now();
    parse("<div>\n\n".repeat(57000));
    expect(performance.now() - s).toBeLessThan(1000);
    expectLinear("unclosed divs", (n) => "<div>\n\n".repeat(n), parse, 20000);
  }, 60000);
});

describe("round 9: #id inside attrs, fence classes", () => {
  const html = (s: string) => renderMarkdown(s, ALL).html;
  it("an #id after other attrs is an id, not a tag", () => {
    expect(html("# H2 {.c #id2}")).toMatch(/<h1[^>]* class="user-c" id="id2">H2<\/h1>/);
    expect(html("*a*{.c #id3}")).toContain('<em class="user-c" id="id3">a</em>');
    expect(html("para {.p #id4}")).toMatch(/<p[^>]* class="user-p" id="id4">para<\/p>/);
    expect(html("para\n{.p #id5}")).toMatch(/<p[^>]* class="user-p" id="id5">/);
    expect(html("- li {.l #id7}")).toContain('<li class="user-l" id="id7">li</li>');
    expect(html("`a`{#one #two}")).toContain('<code id="two">a</code>');
    expect(html('*a*{.c d="e f" #g}')).toContain('id="g"');
    expect(html("*a*{  .c   #d  }")).toContain('<em class="user-c" id="d">a</em>');
    for (const s of ["# H2 {.c #id2}", "*a*{.c #id3}", "para {.p #id4}", "- li {.l #id7}", "`a`{#one #two}"]) {
      expect(html(s), s).not.toContain('class="tag"');
      expect(html(s), s).not.toContain("{");
    }
  });
  it("tags elsewhere still work", () => {
    expect(html("#tag")).toContain('<span class="tag">#tag</span>');
    expect(html("text #tag")).toContain('text <span class="tag">#tag</span>');
    expect(html("{not attrs #tag")).toContain('{not attrs <span class="tag">#tag</span>');
    // braces mid-sentence aren't attrs for the plugin either
    expect(html("text {a b #tag} more")).toContain('<span class="tag">#tag</span>');
    // without the attrs feature, Obsidian reads it as a tag
    expect(renderMarkdown("para {.p #t}", PROFILES.obsidian.features).html).toContain('<span class="tag">#t</span>');
  });
  it("finds attrs blocks in linear time", () => {
    expectLinear(
      "attrs and tags",
      (n) => "a {.c #d} #t *e*{.f #g} {x #y ".repeat(n),
      (s) => renderMarkdown(s, ALL),
      2000,
    );
  }, 60000);
  it("a code fence keeps its classes as well as its id", () => {
    const h = html("```js {.numberLines #code}\nx\n```");
    expect(h).toMatch(/<div class="code-block user-numberLines" id="code"/);
    expect(h).toContain('<code class="language-js">');
    expect(html("```mermaid {.wide}\ngraph TD; A-->B\n```")).toContain('class="mermaid-block user-wide"');
    expect(html("```math {.big}\nx\n```")).toContain('class="math math-display user-big"');
  });
});

describe("round 9 security: raw HTML depth follows the parser (N8)", () => {
  const raw = (src: string) => parserFor(ALL).render(src, { lineOffset: 0 });
  /** How deep the browser's parser would nest the rendered HTML */
  const domDepth = (html: string) => {
    let max = 0;
    const walk = (el: Element, d: number) => {
      max = Math.max(max, d);
      for (const c of Array.from(el.children)) walk(c, d + 1);
    };
    walk(new DOMParser().parseFromString(html, "text/html").body, 0);
    return max;
  };
  const payloads: [string, string][] = [
    ["<div/>", "<div/>\n\n"],
    ["<span></b>", "x <span></b> "],
    ["<div></span>", "<div></span>\n\n"],
  ];
  for (const [name, unit] of payloads) {
    it(`${name}: the parser's nesting stays within the limit`, () => {
      // the markdown around it adds a few levels (p, and so on)
      expect(domDepth(raw(unit.repeat(3000)))).toBeLessThanOrEqual(MAX_HTML_DEPTH + 4);
    }, 30000);
    it(`${name}: 400 KB parses quickly, in linear time`, () => {
      const src = unit.repeat(Math.round(400000 / unit.length));
      const s = performance.now();
      const h = raw(src);
      expect(performance.now() - s).toBeLessThan(1000);
      expect((h.match(/<(?:div|span)[\s/>]/g) ?? []).length).toBeLessThanOrEqual(MAX_HTML_DEPTH);
      expectLinear(name, (n) => unit.repeat(n), raw, 20000);
    }, 60000);
  }
  it(`escapes raw HTML after ${MAX_HTML_TAGS} start tags`, () => {
    // only tags still open when their run of raw HTML ends count: each <kbd> stays open until markdown closes the paragraph
    const h = raw("<kbd>x\n\n".repeat(MAX_HTML_TAGS + 10));
    expect(h.split("<kbd>").length - 1).toBe(MAX_HTML_TAGS);
    expect(h).toContain("&lt;kbd&gt;x");
  });
  it("leaves ordinary HTML alone", () => {
    const doc = [
      "<div class=a>\n<div>\n\ninner\n\n</div>\n</div>",
      "line<br/>break <br> and <img src=a.png/> and <hr/>",
      '<svg width="10" height="10"><g><rect width="5" height="5"/><circle r="2"/><path d="M0 0"/></g></svg>',
      "<math><mi>x</mi><mspace/></math>",
      "<div>\n<span>mismatched</b></span>\n</div>",
      "<details><summary>s</summary>\n\nbody\n\n</details>",
      "x <span>open in one paragraph",
    ].join("\n\n");
    expect(raw(doc)).not.toContain("&lt;");
    // repeated many times it stays well under the limits
    expect(raw((doc + "\n\n").repeat(200))).not.toContain("&lt;");
  });
});

describe("round 10: Pandoc fences name their language by class", () => {
  it("takes the first class as the language when there is no language word", () => {
    const py = html("```{.python}\nprint(1)\n```");
    expect(py).toMatch(/<div class="code-block"[^>]* data-lang="python">/);
    expect(py).toContain('<code class="language-python">');
    const hs = html("```{.haskell .numberLines #h}\nmain = pure ()\n```");
    expect(hs).toMatch(/<div class="code-block user-numberLines" id="h"[^>]* data-lang="haskell">/);
    expect(hs).toContain('<code class="language-haskell">');
  });
  it("detects mermaid and math the same way", () => {
    const r = renderMarkdown("```{.mermaid}\ngraph TD; A-->B\n```\n\n```{.math .big}\nx^2\n```", ALL);
    expect(r.html).toMatch(/<div class="mermaid-block"[^>]*><pre class="mermaid-src">graph TD/);
    expect(r.html).toMatch(/<div class="math math-display user-big"[^>]*>x\^2/);
    expect(r.hasMermaid).toBe(true);
    expect(r.hasMath).toBe(true);
  });
  it("keeps a language word when there is one", () => {
    const js = html("```js {.numberLines}\nx\n```");
    expect(js).toMatch(/<div class="code-block user-numberLines"[^>]* data-lang="js">/);
    expect(js).toContain('<code class="language-js">');
    expect(html("```\nplain\n```")).toContain("<pre><code>plain");
  });
  it("highlights the class-named language", async () => {
    const { hydrateCode } = await import("../../utils/md/hydrate");
    const box = frag(html("```{.python}\ndef f(): return 1\n```")) as HTMLElement;
    await hydrateCode(box);
    expect(box.querySelector("code.language-python span")).not.toBeNull();
  });
});

describe("round 10 security: the depth model never undercounts (N9)", () => {
  const raw = (src: string) => parserFor(ALL).render(src, { lineOffset: 0 });
  const domDepth = (html: string) => {
    let max = 0;
    const walk = (el: Element, d: number) => {
      max = Math.max(max, d);
      for (const c of Array.from(el.children)) walk(c, d + 1);
    };
    walk(new DOMParser().parseFromString(html, "text/html").body, 0);
    return max;
  };
  const payloads: [string, (n: number) => string][] = [
    ["pInDiv", (n) => "x <div>\n\n".repeat(n)],
    ["svgBreakout", (n) => "<svg><p>\n\n" + "<div/>\n\n".repeat(n)],
    ["svgBreakoutInline", (n) => "x <svg><p> y\n\n" + "z <div/> w\n\n".repeat(n)],
    // shapes the model has to get right as well
    ["span then div", (n) => "<span><div></span>\n\n".repeat(n)],
    ["closer in a comment", (n) => "<div><!-- </div> -->\n\n".repeat(n)],
    ["closer in an attribute", (n) => '<div><i title="</div>">\n\n'.repeat(n)],
    ["closer in raw text", (n) => "<div><textarea></div></textarea>\n\n".repeat(n)],
    ["closer in a bogus comment", (n) => "<div><? </div> ?>\n\n".repeat(n)],
    ["button keeps the paragraph open", (n) => "x <button>\n\n".repeat(n)],
    ["table keeps the list item open", (n) => "- x <table>\n\n".repeat(n)],
    ["implied table rows", (n) => "<table><td>\n\n".repeat(n)],
    ["svg integration point", (n) => "<svg><foreignObject>\n\n" + "<div/>\n\n".repeat(n)],
    // a tag that ends the paragraph early, so its end tag no longer closes what follows
    ["hr then span", (n) => "x <hr><span>\n\n".repeat(n)],
    ["stray </p> then span", (n) => "x </p><span>\n\n".repeat(n)],
    ["closed div then span", (n) => "x <div></div><span>\n\n".repeat(n)],
    ["heading then span", (n) => "x <h2>y</h2><span>\n\n".repeat(n)],
    // an end tag the parser stops at markdown's own list item
    ["closer inside a list item", (n) => "<span>\n\n- </span>\n\n".repeat(n)],
    ["callout kept open", (n) => "> [!note]\n> x <table>\n\n".repeat(n)],
    // round 11: formatting a markdown block closed is reopened at the next text, as the parser does
    ["bold across paragraphs", (n) => "<b>x\n\ny\n\n".repeat(n)],
    ["link and bold reopened", (n) => "<a href=#><b>x\n\n".repeat(n)],
    ["misnested bold and div", (n) => "<b>x <div>y</b> z\n\n".repeat(n)],
  ];
  for (const [name, make] of payloads) {
    it(`${name}: real nesting stays within the limit`, () => {
      // markdown adds a few levels of its own (p, li, table rows)
      expect(domDepth(raw(make(3000)))).toBeLessThanOrEqual(MAX_HTML_DEPTH + 8);
    }, 60000);
  }
  it("spans left open in tight list items: nesting beyond markdown's own stays within the limit", () => {
    // a tight list item stays open across its nested list, and so does what its text opened
    const make = (span: string) => Array.from({ length: 60 }, (_, d) => "  ".repeat(d % 30) + "- x " + span.repeat(100)).join("\n");
    expect(domDepth(raw(make("<span>"))) - domDepth(raw(make("")))).toBeLessThanOrEqual(MAX_HTML_DEPTH + 2);
  });
  for (const [name, make] of payloads.slice(0, 3))
    it(`${name}: 400 KB parses in under a second, in linear time`, () => {
      const unit = make(2).length - make(1).length;
      const src = make(Math.round(400000 / unit));
      // sanitising is jsdom's slow DOM; the same output takes ~0.5 s in Chrome
      const s = performance.now();
      renderMarkdown(src, ALL);
      expect(performance.now() - s).toBeLessThan(5000);
      const p = performance.now();
      raw(src);
      expect(performance.now() - p).toBeLessThan(1000);
      expectLinear(name, make, raw, 10000);
    }, 120000);

  for (const [name, make] of payloads.slice(-3)) it(`${name}: the formatting list stays linear`, () => expectLinear(name, make, raw, 10000), 120000);

  it(`the start-tag backstop is ${MAX_HTML_TAGS}`, () => {
    expect(MAX_HTML_TAGS).toBeLessThanOrEqual(5000);
    const h = raw("<span>x\n\n".repeat(MAX_HTML_TAGS + 5));
    expect(h.split("<span>").length - 1).toBe(MAX_HTML_TAGS);
  });

  it("leaves legitimate HTML alone", () => {
    const rows = Array.from({ length: 300 }, (_, i) => `<tr><td>${i}</td><td>b</td><td>c</td></tr>`).join("\n");
    const samples = [
      "<details><summary>More</summary>\n\nHidden **text**.\n\n</details>",
      '<svg viewBox="0 0 10 10" width="20"><g fill="red"><rect width="5" height="5"/><circle cx="7" cy="7" r="2"/></g></svg> inline',
      `<table>\n<thead><tr><th>n</th><th>b</th><th>c</th></tr></thead>\n<tbody>\n${rows}\n</tbody>\n</table>`,
      "<table><tr><td>a<td>b<tr><td>c<td>d</table>",
      "<ul>\n<li>one\n<li>two\n<ul><li>nested<li>more</ul>\n<li>three\n</ul>",
      "<dl><dt>t<dd>d<dt>t2<dd>d2</dl>",
      "x <span>unclosed span in a paragraph\n\nnext paragraph",
      "<p>one\n<p>two\n<p>three",
      "a <kbd>Ctrl</kbd>+<kbd>C</kbd>, H<sub>2</sub>O, <mark>hi</mark>, <abbr title=x>X</abbr>",
      "<div>\n<span>mismatched</b></span>\n</div>",
      "<ruby>漢<rp>(</rp><rt>kan<rt>ji</ruby>",
      "<select><option>a<option>b<optgroup label=g><option>c</select>",
      "<!-- a comment with <div> inside -->\n\ntext",
      "<pre>\n<b>bold</b> in pre\n</pre>",
    ];
    for (const s of samples) expect(raw(s), s).not.toContain("&lt;");
    // repeated, they stay under the limits
    expect(raw(samples.join("\n\n") + "\n\n")).not.toContain("&lt;");
    expect(raw((samples.slice(3).join("\n\n") + "\n\n").repeat(40))).not.toContain("&lt;");
  });
});

describe("round 10: the start-tag backstop spares long tables and lists", () => {
  const raw = (src: string) => parserFor(ALL).render(src, { lineOffset: 0 });
  it("a closed 3,000-row × 5-cell HTML table stays HTML", () => {
    const rows = Array.from({ length: 3000 }, (_, i) => `<tr><td>${i}</td><td>a</td><td>b</td><td>c</td><td>d</td></tr>`).join("\n");
    const h = raw(`<table>\n<thead><tr><th>n</th><th>a</th><th>b</th><th>c</th><th>d</th></tr></thead>\n<tbody>\n${rows}\n</tbody>\n</table>`);
    expect(h).not.toContain("&lt;");
    expect(h.split("<tr>").length - 1).toBe(3001);
  });
  it("a 6,000-item HTML list stays HTML", () => {
    const h = raw(`<ul>\n${Array.from({ length: 6000 }, (_, i) => `<li>item ${i}</li>`).join("\n")}\n</ul>\n\n<dl>${"<dt>t<dd>d".repeat(3000)}</dl>`);
    expect(h).not.toContain("&lt;");
  });
  it(`still trips after ${MAX_HTML_TAGS} counted tags`, () => {
    const h = raw("x <sub>y\n\n".repeat(MAX_HTML_TAGS + 1));
    expect(h.split("<sub>").length - 1).toBe(MAX_HTML_TAGS);
    expect(h).toContain("&lt;sub&gt;y");
  });
  it("optgroup and ruby tags left open still count: outside select and ruby they nest", () => {
    expect(raw("x <optgroup>y\n\n".repeat(MAX_HTML_TAGS + 1))).toContain("&lt;optgroup&gt;");
    expect(raw("x <rt>y\n\n".repeat(MAX_HTML_TAGS + 1))).toContain("&lt;rt&gt;");
  });
});
