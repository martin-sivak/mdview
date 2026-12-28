// @vitest-environment jsdom
// Raw HTML the browser's parser would nest or multiply without bound: the
// depth model, its backstops, and how fast they run. (Split from fixes.test.ts
// so the two heavy files run side by side.)
import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../../utils/md/render";
import { PROFILES, parserFor } from "../../utils/md/parser";
import { MAX_HTML_DEPTH, MAX_HTML_REBUILT, MAX_HTML_TAGS } from "../../utils/md/plugins";
import { expectLinear } from "./helpers";

const ALL = PROFILES.everything.features;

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
    it(`${name}: 150 KB parses quickly, in linear time`, async () => {
      const src = unit.repeat(Math.round(150000 / unit.length));
      const s = performance.now();
      const h = raw(src);
      expect(performance.now() - s).toBeLessThan(750);
      expect((h.match(/<(?:div|span)[\s/>]/g) ?? []).length).toBeLessThanOrEqual(MAX_HTML_DEPTH);
      await expectLinear(name, (n) => unit.repeat(n), raw, 8000);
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
    it(`${name}: 150 KB parses quickly, in linear time`, async () => {
      const unit = make(2).length - make(1).length;
      const src = make(Math.round(150000 / unit));
      // sanitising is jsdom's slow DOM (Chrome takes ~0.5 s for 400 KB); 50 KB keeps this test from blocking the worker
      const s = performance.now();
      renderMarkdown(make(Math.round(50000 / unit)), ALL);
      expect(performance.now() - s).toBeLessThan(1500);
      await new Promise((resolve) => setTimeout(resolve, 0));
      const p = performance.now();
      raw(src);
      expect(performance.now() - p).toBeLessThan(750);
      await expectLinear(name, make, raw, 5000);
    }, 120000);

  for (const [name, make] of payloads.slice(-3)) it(`${name}: the formatting list stays linear`, () => expectLinear(name, make, raw, 5000), 120000);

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

describe("round 12 security: formatting the parser reopens stays bounded (N10)", () => {
  const raw = (src: string) => parserFor(ALL).render(src, { lineOffset: 0 });
  const parse = (src: string) => new DOMParser().parseFromString(raw(src), "text/html").body;
  const bolds = (n: number) => Array.from({ length: n }, (_, i) => `<b title=${i}>`);
  const payloads: [string, (k: number) => string][] = [
    // after a raw <table>, every paragraph is moved out in front of it and gets the whole list reopened
    [
      "fosterBomb",
      (k) =>
        "<table>\n\n" +
        bolds(100)
          .map((b) => b + "x\n\n")
          .join("") +
        "y\n\n".repeat(k),
    ],
    ["fosterBombInline", (k) => "<table>\n\np " + bolds(100).join("") + "x\n\n" + "y\n\n".repeat(k)],
    ["fosterFmt", (k) => "<table>\n\n" + Array.from({ length: k }, (_, i) => `<b title=${i}>x\n\n`).join("")],
    // the limit trips while the parser is inside svg or math
    [
      "fosterBombSvg",
      (k) =>
        "<table>\n\n" +
        bolds(100)
          .map((b) => b + "x\n\n")
          .join("") +
        "<svg><g>\n\n" +
        "y\n\n".repeat(k),
    ],
    [
      "fosterBombMath",
      (k) =>
        "<math><mi>\n\n<table>\n\n" +
        bolds(100)
          .map((b) => b + "x\n\n")
          .join("") +
        "y\n\n".repeat(k),
    ],
    // the limit trips on a raw token read inside svg, so the end tags that empty the list are read in foreign content
    [
      "drainInSvg",
      (k) =>
        "<table>\n\n" +
        bolds(100)
          .map((b) => b + "x\n\n")
          .join("") +
        "p <svg> y " +
        "<g>".repeat(200) +
        " z\n\n" +
        "y\n\n".repeat(k),
    ],
    // normal flow: closed by each paragraph, reopened in the next
    [
      "normalFlow",
      (k) =>
        bolds(120)
          .map((b) => b + "x\n\n")
          .join("") + "y\n\n".repeat(k),
    ],
  ];
  const sized = (make: (k: number) => string, bytes: number) => {
    let k = 1;
    while (make(k).length < bytes) k *= 2;
    return make(k);
  };
  const breathe = () => new Promise((resolve) => setTimeout(resolve, 0));
  const best2 = (src: string) => Math.min(...[0, 1].map(() => -performance.now() + (raw(src), performance.now())));
  for (const [name, make] of payloads)
    it(`${name}: past the reopening budget, elements stay proportional to the input and the list empties`, async () => {
      // ~30 KB: the budget trips within the first few hundred paragraphs, and thousands more follow to show nothing is reopened
      const src = sized(make, 30000);
      // render-only, against markdown's own time for as many short paragraphs
      const plain = best2("y\n\n".repeat(Math.round(src.length / 3)));
      await breathe();
      expect(best2(src)).toBeLessThan(2 * plain + 150);
      await breathe();
      const body = parse(src);
      // what markdown makes of the same text with no raw HTML in it (nothing implied there, so its tags are its elements)
      const own = (raw(src.replace(/</g, "&lt;")).match(/<[a-z]/g) ?? []).length;
      // the reopening budget is a fixed cost; past it, raw HTML adds a bounded number of elements per byte
      expect((body.querySelectorAll("*").length - own - MAX_HTML_REBUILT) / (src.length / 100)).toBeLessThan(10);
      // nothing is reopened into the last paragraph any more
      const ps = body.querySelectorAll("p");
      expect(ps[ps.length - 1]!.children.length).toBe(0);
    }, 60000);
  // scaling: render time, the cheap path (the page's size follows from the check above holding at every size)
  for (const [name, make] of payloads) it(`${name}: renders in linear time`, () => expectLinear(name, make, raw, 5000), 120000);

  it(`trips after ${MAX_HTML_REBUILT} reopened elements, and realistic documents stay far below`, () => {
    // 10 bold left open, reopened into each later paragraph
    const h = raw("p " + bolds(10).join("") + " x\n\n" + "y\n\n<b>z\n\n".repeat(MAX_HTML_REBUILT));
    expect(h).toContain("&lt;b&gt;");
    // a <b> carried across one paragraph break, many times
    expect(raw("<b>bold\n\nstill</b> done\n\n".repeat(3000))).not.toContain("&lt;");
  });
});

describe("round 13: the model's shortcuts change nothing", () => {
  // markdown the model skips (balanced inline markup, markdown's own blocks read only when needed)
  // must leave every decision as reading it all would: random mixes of markdown and broken HTML
  const frags = [
    "# h\n\n",
    "para *em* **b** `c` [l](u)\n\n",
    "- a\n- b\n  - c\n\n",
    "1. x\n\n   y\n\n",
    "> q\n> > qq\n\n",
    "> [!note] T\n> body\n\n",
    "|a|b|\n|-|-|\n|1|2|\n\n",
    "```js\nx<y\n```\n\n",
    "    code\n\n",
    "---\n\n",
    "text <b>bold\n\n",
    "</b> close\n\n",
    "<div>\n\n",
    "</div>\n\n",
    "<details><summary>S</summary>\n\n",
    "</details>\n\n",
    "x <span>s",
    "</span>",
    "<table>\n\n",
    "<td>",
    "<svg><g>\n\n",
    "<svg><g> *em* `c`\n\n",
    "- <svg><g> *em*\n",
    "| <svg> **x** | y |\n|-|-|\n| <math> *z* | w |\n\n",
    "</svg>",
    "<!-- c -->",
    "<!-- open\n\n",
    "-->",
    "<i title=1>",
    "<a href=#>a",
    "</a>",
    "<p>",
    "</p>",
    "<textarea>",
    "</textarea>",
    "<math><mi>",
    "<ul><li>",
    "</li></ul>",
    "<em>",
    "</em>",
    " <kbd>K</kbd> ",
    "$x$ ",
    "\n\n",
    "  - nested <b>x\n",
    "<b><div>y</b>z\n\n",
    "<select><option>o\n\n",
    "<template>",
    "</template>",
    "<h2>H</h2>",
  ];
  const md = parserFor(ALL);
  it("markdown's own elements inside one token don't count toward the depth, read or skipped", () => {
    // at the limit exactly: a transient <code> (or a fence's wrappers) counted would trip it
    for (const block of ["para `c`\n\n", "```\nx\n```\n\n", "- *a* `b`\n\n"]) {
      const src = "<div>\n\n".repeat(MAX_HTML_DEPTH) + block + "</div>\n\n<b>x</b>\n";
      const fast = md.render(src, { lineOffset: 0 });
      expect(fast).toBe(md.render(src, { lineOffset: 0, htmlDepthExact: true }));
      expect(fast).toContain("<b>x</b>");
    }
  });
  it("2,000 random documents render the same either way", () => {
    let seed = 12345;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
    let differ = 0;
    for (let d = 0; d < 2000; d++) {
      let src = "";
      for (let i = 0, len = 5 + rnd(d % 50 ? 60 : 1500); i < len; i++) src += frags[rnd(frags.length)];
      if (md.render(src, { lineOffset: 0 }) !== md.render(src, { lineOffset: 0, htmlDepthExact: true })) differ++;
    }
    expect(differ).toBe(0);
  }, 60000);
});
