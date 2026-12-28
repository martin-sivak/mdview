// @vitest-environment jsdom
// Round 11: the raw-HTML depth model follows the tree builder closely enough
// that ordinary documents (READMEs, long tables, anchors, custom elements,
// HTML left open across markdown blocks) never trip it.
import { describe, expect, it } from "vitest";
import { PROFILES, parserFor } from "../../utils/md/parser";

const raw = (src: string) => parserFor(PROFILES.everything.features).render(src, { lineOffset: 0 });

/** Raw tags the parser shows as text (outside code), and whether the last line's <kbd> survived */
function inspect(html: string) {
  const body = new DOMParser().parseFromString(html, "text/html").body;
  const w = body.ownerDocument.createTreeWalker(body, 4 /* NodeFilter.SHOW_TEXT */);
  let escaped = 0;
  let first = "";
  while (w.nextNode()) {
    const n = w.currentNode as Text;
    if (n.parentElement?.closest("pre, code")) continue;
    const m = n.data.match(/<\/?[a-zA-Z][^<>]*>/g);
    if (m) {
      escaped += m.length;
      first ||= n.data.slice(0, 120);
    }
  }
  const last = Array.from(body.querySelectorAll("kbd")).some((k) => k.textContent === "LAST");
  return { escaped, first, last };
}

const R = (n: number, f: (i: number) => string) => Array.from({ length: n }, (_, i) => f(i)).join("");
const icon =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M5 13l4 4L19 7"/><circle cx="12" cy="12" r="10"></circle></svg>';
const readme = `<p align="center">
  <img src="logo.png" alt="Logo" width="120">
</p>

<h1 align="center">Project</h1>

<p align="center">
  <a href="https://ci"><img src="https://img.shields.io/badge/ci-passing-green" alt="CI"></a>
  <a href="https://npm"><img src="https://img.shields.io/npm/v/x" alt="npm"></a>
</p>

<div align="center">

**Bold intro** with [link](https://x)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="dark.png">
  <source media="(prefers-color-scheme: light)" srcset="light.png">
  <img alt="shot" src="light.png">
</picture>

<details>
<summary><b>Install</b></summary>

\`\`\`bash
npm i x <not-a-tag>
\`\`\`

- one
- two
  - nested

</details>

<details open><summary>Second</summary>
<p>HTML para</p>
<ul><li>a</li><li>b</li></ul>
</details>

Press <kbd>Ctrl</kbd>+<kbd>K</kbd>.

<!-- prettier-ignore -->
| a | b |
|---|---|
| x<br>y | <sup>1</sup> |

<!-- prettier-ignore-start -->
Text with <!-- inline comment --> inside.
<!-- prettier-ignore-end -->

<table>
<tr>
<td>

**md in cell**

- l1
- l2

</td>
<td>

\`\`\`js
const x = "<div>";
\`\`\`

</td>
</tr>
</table>

> quote with <kbd>Q</kbd> and <span style="color:red">red</span>
>
> <details><summary>in quote</summary>
>
> hidden
>
> </details>

> [!NOTE]
> Callout <kbd>N</kbd> <sub>sub</sub>
> <div>div in callout</div>

- item <kbd>I</kbd>
  <details><summary>li</summary>

  inside li

  </details>
- item2 <img src="x.png" width="10">

Text<sup><a href="#fn1" id="r1">[1]</a></sup> end.

<p id="fn1"><sup>1</sup> Footnote.</p>

END-MARK <kbd>LAST</kbd>
`;
const cases: Record<string, { md: string }> = {
  readme: { md: readme },
  readme_x40: { md: R(40, () => readme) },
  table1000: {
    md:
      "<table>\n<thead><tr><th>N</th><th>Code</th><th>Link</th></tr></thead>\n<tbody>\n" +
      R(1000, (i) => `<tr><td>${i}</td><td><code>f${i}()</code></td><td><a href="#a${i}">a${i}</a><br></td></tr>\n`) +
      "</tbody></table>\n\nEND <kbd>LAST</kbd>\n",
  },
  table2000_3tags: {
    md: "<table>\n" + R(2000, (i) => `<tr><td><code>c${i}</code></td><td><a href="#">l</a></td><td><b>b</b></td></tr>\n`) + "</table>\n\nEND <kbd>LAST</kbd>\n",
  },
  table_noclose: { md: "<table>\n" + R(1500, (i) => `<tr><td>${i}<td>x<br>y\n`) + "</table>\n\nEND <kbd>LAST</kbd>\n" },
  paras2000_span: { md: R(2000, (i) => `Paragraph ${i} has <span class="x">span</span> text.\n\n`) + "END <kbd>LAST</kbd>\n" },
  paras2000_kbd3: { md: R(2000, (i) => `Shortcut ${i}: <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>${i}</kbd>\n\n`) + "END <kbd>LAST</kbd>\n" },
  icons1500: { md: R(1500, (i) => `- ${icon} feature ${i}\n`) + "\nEND <kbd>LAST</kbd>\n" },
  icons_table: { md: "| f | a | b | c |\n|---|---|---|---|\n" + R(500, (i) => `| f${i} | ${icon} | ${icon} | ${icon} |\n`) + "\nEND <kbd>LAST</kbd>\n" },
  anchors_selfclose: { md: R(200, (i) => `<a name="s${i}"/>\n\n## Section ${i}\n\nText.\n\n`) + "END <kbd>LAST</kbd>\n" },
  anchors_open: { md: R(200, (i) => `<a name="s${i}"></a>\n## Section ${i}\n\nText.\n\n`) + "END <kbd>LAST</kbd>\n" },
  anchors_heading_inline: { md: R(200, (i) => `## <a id="h${i}"/>Section ${i}\n\nText.\n\n`) + "END <kbd>LAST</kbd>\n" },
  anchors_unclosed_inline: { md: R(200, (i) => `## <a name="h${i}">Section ${i}\n\nText.\n\n`) + "END <kbd>LAST</kbd>\n" },
  p_inline_unclosed: { md: R(200, (i) => `Line ${i}<p>continued\n\n`) + "END <kbd>LAST</kbd>\n" },
  p_inline_listitems: { md: R(200, (i) => `- item ${i}<p>more</p>\n`) + "\nEND <kbd>LAST</kbd>\n" },
  b_across_paras: { md: R(200, (i) => `<b>bold ${i}\n\nstill</b> done\n\n`) + "END <kbd>LAST</kbd>\n" },
  details_in_li_dedent: { md: R(60, (i) => `- Item ${i}\n  <details>\n  <summary>More</summary>\n\n  - sub\n\n</details>\n\n`) + "END <kbd>LAST</kbd>\n" },
  nested_list20: {
    md:
      R(20, (i) => "  ".repeat(i) + `- level ${i}\n`) +
      "  ".repeat(20) +
      "- bottom <kbd>K</kbd> <span>s</span> <details><summary>d</summary>x</details>\n\nEND <kbd>LAST</kbd>\n",
  },
  nested_list33: { md: R(33, (i) => "  ".repeat(i) + `- level ${i}\n`) + "  ".repeat(33) + "- bottom <kbd>K</kbd>\n\nEND <kbd>LAST</kbd>\n" },
  nested_quote30: { md: ">".repeat(30) + " deep <kbd>Q</kbd>\n\nEND <kbd>LAST</kbd>\n" },
  nested_quote70: { md: ">".repeat(70) + " deep\n\nlater para\n\nEND <kbd>LAST</kbd>\n" },
  quote_list_mix: { md: R(10, (i) => "> ".repeat(i + 1) + "- x\n") + "> ".repeat(11) + "<div><b>bottom</b> <kbd>B</kbd></div>\n\nEND <kbd>LAST</kbd>\n" },
  divs_center_many: { md: R(300, (i) => `<div align="center">\n\n### T${i}\n\n<img src="x.png">\n\n</div>\n\n`) + "END <kbd>LAST</kbd>\n" },
  p_center_unclosed: { md: R(300, (i) => `<p align="center"><img src="x.png">\n\n### T${i}\n\n`) + "END <kbd>LAST</kbd>\n" },
  comments_many: { md: R(1000, (i) => `<!-- c${i} -->\nText ${i} <!-- inline </div> -->\n\n`) + "END <kbd>LAST</kbd>\n" },
  iframes: { md: R(50, (i) => `<iframe src="https://example.com/${i}" width="10"></iframe>\n\n`) + "END <kbd>LAST</kbd>\n" },
  video_audio: { md: R(100, (i) => `<video controls src="v.mp4"><track kind="captions"></video> <audio src="a.mp3"></audio>\n\n`) + "END <kbd>LAST</kbd>\n" },
  custom_elems: { md: R(200, (i) => `<my-el x="1">c</my-el> <x-y/> text\n\n`) + "END <kbd>LAST</kbd>\n" },
  html_lists_long: { md: "<ul>\n" + R(3000, (i) => `<li><b>${i}</b> item\n`) + "</ul>\n\nEND <kbd>LAST</kbd>\n" },
  dl_long: { md: "<dl>\n" + R(1000, (i) => `<dt><code>k${i}</code><dd>v\n`) + "</dl>\n\nEND <kbd>LAST</kbd>\n" },
  select_opts: { md: "<select>\n" + R(500, (i) => `<option>${i}\n`) + "</select>\n\nEND <kbd>LAST</kbd>\n" },
  ruby_many: { md: R(300, (i) => `<ruby>漢<rp>(</rp><rt>kan</rt><rp>)</rp></ruby>\n\n`) + "END <kbd>LAST</kbd>\n" },
  br_variants: { md: R(500, (i) => `a<br>b<br/>c</br>d<BR />\n\n`) + "END <kbd>LAST</kbd>\n" },
  img_selfclose_p: { md: R(300, (i) => `<p><img src="x.png"/></p>\n<p>caption<br/>\n\n`) + "END <kbd>LAST</kbd>\n" },
  custom_closed: { md: R(300, (i) => `<my-el x="1">c</my-el> and <x-foo>y</x-foo> text\n\n`) + "END <kbd>LAST</kbd>\n" },
  custom_selfclose: { md: R(300, (i) => `text <x-y/> more\n\n`) + "END <kbd>LAST</kbd>\n" },
  fa_icon_closed: { md: R(300, (i) => `- <i class="fa fa-check"></i> feature ${i}\n`) + "\nEND <kbd>LAST</kbd>\n" },
  anchor_para_selfclose: { md: R(300, (i) => `<a name="p${i}"/>Paragraph ${i}.\n\n`) + "END <kbd>LAST</kbd>\n" },
  anchor_block_open: { md: R(300, (i) => `<a name="s${i}">\n\n## S${i}\n\ntext\n\n`) + "END <kbd>LAST</kbd>\n" },
  anchor_heading_closed: { md: R(300, (i) => `## <a name="h${i}"></a>Section ${i}\n\ntext\n\n`) + "END <kbd>LAST</kbd>\n" },
  span_selfclose_heading: { md: R(300, (i) => `## <span id="h${i}"/>Section ${i}\n\ntext\n\n`) + "END <kbd>LAST</kbd>\n" },
  table1600_3tags: {
    md: "<table>\n" + R(1600, (i) => `<tr><td><code>c${i}</code></td><td><a href="#">l</a></td><td><b>b</b></td></tr>\n`) + "</table>\n\nEND <kbd>LAST</kbd>\n",
  },
  table1700_3tags: {
    md: "<table>\n" + R(1700, (i) => `<tr><td><code>c${i}</code></td><td><a href="#">l</a></td><td><b>b</b></td></tr>\n`) + "</table>\n\nEND <kbd>LAST</kbd>\n",
  },
  md_table_html_cells: {
    md: "| a | b | c |\n|---|---|---|\n" + R(2000, (i) => `| <code>x</code> | <a href="#">y</a> | <b>z</b> |\n`) + "\nEND <kbd>LAST</kbd>\n",
  },
};

describe("round 11: ordinary HTML never trips the depth model", () => {
  for (const [name, c] of Object.entries(cases)) {
    it(`${name}: nothing shows as text`, () => {
      const r = inspect(raw(c.md));
      expect(r.first).toBe("");
      expect(r.escaped).toBe(0);
      expect(r.last).toBe(true);
    }, 30000);
  }
});

describe("round 11: where the browser itself nests, the limit still holds", () => {
  it("self-closed <i/> in a tight list: the newline between items reopens the <i>, so the list really nests", () => {
    const md = Array.from({ length: 300 }, (_, i) => `- <i class="fa fa-check"/> feature ${i}\n`).join("") + "\nEND <kbd>LAST</kbd>\n";
    const h = raw(md);
    let max = 0;
    const walk = (el: Element, d: number) => {
      max = Math.max(max, d);
      for (const c of Array.from(el.children)) walk(c, d + 1);
    };
    walk(new DOMParser().parseFromString(h, "text/html").body, 0);
    expect(h).toContain("&lt;i class=");
    expect(max).toBeLessThanOrEqual(130);
  });
});

describe("round 13: elements closed by their own end tag stop counting toward the backstop", () => {
  it("8,000 <details> blocks split across markdown blocks stay HTML", () => {
    const h = raw("<details><summary>Q</summary>\n\nA **md**.\n\n</details>\n\n".repeat(8000) + "END <kbd>LAST</kbd>\n");
    expect(h).not.toContain("&lt;");
    expect(h).toMatch(/<\/details>\s*<p[^>]*>END <kbd>LAST<\/kbd><\/p>\s*$/);
  });
  it("a long mixed document with a <details> per section stays HTML", () => {
    const unit =
      "## Heading\n\nSome *text* with **bold**, `code`, a [link](http://x.y) and <kbd>K</kbd>.\n\n- item one\n- item two\n  - nested\n\n> quote\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\nlet x = 1;\n```\n\n<details><summary>More</summary>\n\nHidden **md**.\n\n</details>\n\n";
    expect(raw(unit.repeat(6000))).not.toContain("&lt;details");
  });
});
