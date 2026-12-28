// Flavour profiles. Flavours genuinely conflict (single `~` is strikethrough
// on GitHub but subscript in Pandoc; `\(…\)` is math in Pandoc and MkDocs but
// escaped parentheses on GitHub), so each profile is a feature set, and every
// feature can be toggled.
import MarkdownItCtor from "markdown-it";
import type { MarkdownIt, RendererRule, Token } from "markdown-it";
import { full as emoji } from "markdown-it-emoji";
import { footnote } from "@mdit/plugin-footnote";
import { tasklist } from "@mdit/plugin-tasklist";
import { sub } from "@mdit/plugin-sub";
import { sup } from "@mdit/plugin-sup";
import { mark } from "@mdit/plugin-mark";
import { ins } from "@mdit/plugin-ins";
import { abbr } from "@mdit/plugin-abbr";
import { dl } from "@mdit/plugin-dl";
import { attrs } from "@mdit/plugin-attrs";
import { spoiler } from "@mdit/plugin-spoiler";
import { tex } from "@mdit/plugin-tex";
import {
  admonitions,
  blockAttrs,
  blockRefs,
  capHtmlDepth,
  capTableColumns,
  inlineAttrs,
  bracketMathInline,
  callouts,
  escapeHtml,
  fencedDivs,
  hashtags,
  headingIds,
  inlineDisplayMath,
  singleTilde,
  sourceLines,
  strictLinkify,
  taskLines,
  wikilinks,
} from "./plugins";

export const FEATURES = {
  html: { label: "Raw HTML", hint: "Inline HTML in the source (always sanitised)" },
  linkify: { label: "Autolinks", hint: "Bare URLs become links" },
  breaks: { label: "Line breaks", hint: "A single newline is a line break (Obsidian, GitHub comments)" },
  typographer: { label: "Smart typography", hint: "Curly quotes, dashes and ellipses" },
  tables: { label: "Tables", hint: "Pipe tables (GFM)" },
  strikethrough: { label: "Strikethrough", hint: "~~struck~~" },
  tildeStrike: { label: "Single-tilde strikethrough", hint: "~struck~ (GitHub; off when sub/superscript is on)" },
  tasklists: { label: "Task lists", hint: "- [x] done" },
  footnotes: { label: "Footnotes", hint: "[^1] and inline ^[notes]" },
  callouts: { label: "Callouts", hint: "> [!NOTE] (GitHub) and > [!tip]- Title (Obsidian)" },
  admonitions: { label: "Admonitions", hint: '!!! note "Title" (MkDocs)' },
  fencedDivs: { label: "Fenced divs", hint: "::: warning (Pandoc, Docusaurus)" },
  wikilinks: { label: "Wiki links", hint: "[[Page]] and ![[embed.png]]" },
  hashtags: { label: "Tags", hint: "#tag (Obsidian)" },
  comments: { label: "Comments", hint: "%% hidden %% (Obsidian)" },
  mark: { label: "Highlight", hint: "==marked==" },
  subsup: { label: "Sub/superscript", hint: "H~2~O and x^2^ (Pandoc)" },
  insert: { label: "Insert", hint: "++inserted++" },
  deflists: { label: "Definition lists", hint: "Term / : definition" },
  abbr: { label: "Abbreviations", hint: "*[HTML]: HyperText Markup Language" },
  attrs: { label: "Attributes", hint: "{#id .class} after headings, images, links" },
  spoiler: { label: "Spoilers", hint: "!!hidden!! text" },
  emoji: { label: "Emoji", hint: ":tada: shortcodes" },
  math: { label: "Math", hint: "$inline$, $$display$$, ```math" },
  mathBrackets: { label: "Bracket math", hint: "\\(inline\\) and \\[display\\] (Pandoc, MkDocs)" },
  mermaid: { label: "Diagrams", hint: "```mermaid" },
} as const;

export type Feature = keyof typeof FEATURES;
export type FeatureSet = Record<Feature, boolean>;

const NONE = Object.fromEntries(Object.keys(FEATURES).map((k) => [k, false])) as FeatureSet;
const on = (...f: Feature[]): FeatureSet => ({ ...NONE, ...Object.fromEntries(f.map((k) => [k, true])) });

const GFM: Feature[] = ["html", "linkify", "tables", "strikethrough", "tasklists", "footnotes", "callouts", "emoji", "math", "mermaid"];

export const PROFILES = {
  everything: {
    label: "Everything",
    hint: "Every syntax below that does not conflict with another",
    features: on(
      ...GFM,
      "mathBrackets",
      "admonitions",
      "fencedDivs",
      "wikilinks",
      "hashtags",
      "comments",
      "mark",
      "subsup",
      "insert",
      "deflists",
      "abbr",
      "attrs",
      "spoiler",
    ),
  },
  gfm: { label: "GitHub", hint: "GitHub Flavored Markdown with alerts, math and Mermaid", features: on(...GFM, "tildeStrike") },
  obsidian: {
    label: "Obsidian",
    hint: "Wiki links, embeds, callouts, tags, comments, highlights",
    features: on(...GFM, "breaks", "wikilinks", "hashtags", "comments", "mark"),
  },
  pandoc: {
    label: "Pandoc",
    hint: "Fenced divs, attributes, definition lists, sub/superscript, smart typography",
    features: on(
      "html",
      "tables",
      "strikethrough",
      "tasklists",
      "footnotes",
      "fencedDivs",
      "subsup",
      "deflists",
      "attrs",
      "math",
      "mathBrackets",
      "typographer",
      "mermaid",
    ),
  },
  mkdocs: {
    label: "MkDocs",
    hint: "Admonitions, attributes, abbreviations, highlights (Material for MkDocs)",
    features: on(
      "html",
      "tables",
      "strikethrough",
      "tasklists",
      "footnotes",
      "admonitions",
      "mark",
      "insert",
      "subsup",
      "deflists",
      "abbr",
      "attrs",
      "emoji",
      "math",
      "mathBrackets",
      "mermaid",
    ),
  },
  commonmark: { label: "CommonMark", hint: "The strict core specification, nothing added", features: on("html") },
} satisfies Record<string, { label: string; hint: string; features: FeatureSet }>;

export type ProfileId = keyof typeof PROFILES;

export function parseInfo(info: string): { lang: string; title: string } {
  const lang = (info.trim().split(/[\s{]/)[0] ?? "").toLowerCase();
  const t = /title=(?:"([^"]*)"|'([^']*)'|(\S+))/.exec(info);
  return { lang, title: t ? (t[1] ?? t[2] ?? t[3] ?? "") : "" };
}

export function createParser(f: FeatureSet): MarkdownIt {
  const md = new MarkdownItCtor(f.tables || f.strikethrough || f.linkify ? "default" : "commonmark", {
    html: f.html,
    linkify: f.linkify,
    breaks: f.breaks,
    typographer: f.typographer,
  });
  if (!f.tables) md.disable("table", true);
  if (!f.strikethrough) md.disable("strikethrough", true);
  // fuzzy matching finds `www.` hosts and bare emails (GitHub links both);
  // strictLinkify then drops bare domains
  md.linkify.set({ fuzzyLink: true, fuzzyEmail: true });
  if (f.linkify) md.use(strictLinkify, { mark: f.mark });
  if (f.tildeStrike && f.strikethrough && !f.subsup) md.use(singleTilde);

  md.use(sourceLines);
  // limits on input whose markup the browser itself chokes on
  if (f.tables) md.use(capTableColumns);
  if (f.html) md.use(capHtmlDepth);
  // inline attrs are our own linear rule: the plugin's was quadratic per paragraph
  if (f.attrs) md.use(attrs, { rule: ["heading", "fence", "table", "list", "block", "hr"] }).use(inlineAttrs);
  if (f.tasklists) md.use(tasklist, { disabled: false, label: true }).use(taskLines);
  if (f.footnotes) md.use(footnote);
  if (f.callouts) md.use(callouts);
  if (f.admonitions) md.use(admonitions);
  if (f.fencedDivs) md.use(fencedDivs);
  if (f.wikilinks) md.use(wikilinks).use(blockRefs);
  if (f.hashtags) md.use(hashtags, { attrs: f.attrs });
  if (f.mark) md.use(mark);
  if (f.subsup) md.use(sub).use(sup);
  if (f.insert) md.use(ins);
  if (f.deflists) md.use(dl);
  if (f.abbr) md.use(abbr);
  if (f.spoiler) md.use(spoiler);
  if (f.emoji) md.use(emoji);
  if (f.math) {
    // TeX is emitted as text in a placeholder; KaTeX is loaded and run in the
    // browser only when a document contains math
    md.use(tex, {
      // GitHub reads `\(` as an escaped parenthesis, so brackets are their own feature
      delimiters: f.mathBrackets ? "all" : "dollars",
      mathFence: true,
      render: (content: string, display: boolean, env: Record<string, unknown>) => {
        env.hasMath = true;
        return display ? `<div class="math math-display">${escapeHtml(content)}</div>\n` : `<span class="math math-inline">${escapeHtml(content)}</span>`;
      },
    });
    // the plugin's renderer sees only the TeX, so the block's id and line go on afterwards
    const mathBlock = md.renderer.rules.math_block;
    if (mathBlock)
      md.renderer.rules.math_block = (tokens, idx, opts, env, self) =>
        mathBlock(tokens, idx, opts, env, self).replace(/^<div class="math math-display"/, (m) => m + blockAttrs(tokens[idx]!));
    if (f.mathBrackets) md.use(bracketMathInline);
    // a span, not a div: it sits inside a paragraph
    md.use(inlineDisplayMath, (content: string, env: Record<string, unknown>) => {
      env.hasMath = true;
      return `<span class="math math-display">${escapeHtml(content)}</span>`;
    });
  }

  md.renderer.rules.fence = ((tokens: Token[], idx: number, _opts: unknown, env: { hasMermaid?: boolean; hasCode?: boolean; hasMath?: boolean }) => {
    const tok = tokens[idx]!;
    const info = parseInfo(tok.info);
    const { title } = info;
    let { lang } = info;
    // the id (a `^block` ref or `{#id}`) and `{.class}` name the whole block
    const lineAttr = blockAttrs(tok);
    const classes = String(tok.attrGet("class") ?? "")
      .split(/\s+/)
      .filter(Boolean);
    // Pandoc: with no language word (```{.python .numberLines}), the first class is the language
    if (!lang && classes.length) lang = classes.shift()!.toLowerCase();
    const extra = classes.length ? ` ${escapeHtml(classes.join(" "))}` : "";
    if (f.math && (lang === "math" || (lang === "latex" && tok.info.trim() === "latex math"))) {
      env.hasMath = true;
      return `<div class="math math-display${extra}"${lineAttr}>${escapeHtml(tok.content)}</div>\n`;
    }
    if (f.mermaid && lang === "mermaid") {
      env.hasMermaid = true;
      return `<div class="mermaid-block${extra}"${lineAttr}><pre class="mermaid-src">${escapeHtml(tok.content)}</pre></div>\n`;
    }
    env.hasCode = true;
    const code = escapeHtml(tok.content);
    const langAttr = lang ? ` data-lang="${escapeHtml(lang)}"` : "";
    const cls = lang ? ` class="language-${escapeHtml(lang)}"` : "";
    const head = title ? `<div class="code-title">${escapeHtml(title)}</div>` : "";
    return `<div class="code-block${extra}"${lineAttr}${langAttr}>${head}<pre><code${cls}>${code}</code></pre></div>\n`;
  }) as RendererRule;
  md.renderer.rules.code_block = ((tokens: Token[], idx: number, _o: unknown, env: { hasCode?: boolean }) => {
    env.hasCode = true;
    return `<div class="code-block"${blockAttrs(tokens[idx]!)}><pre><code>${escapeHtml(tokens[idx]!.content)}</code></pre></div>\n`;
  }) as RendererRule;
  // tables scroll sideways instead of overflowing the page
  md.renderer.rules.table_open = (tokens, idx, opts, _env, self) => `<div class="table-wrap">${self.renderToken(tokens, idx, opts)}`;
  md.renderer.rules.table_close = (tokens, idx, opts, _env, self) => `${self.renderToken(tokens, idx, opts)}</div>`;

  md.use(headingIds);
  return md;
}

const cache = new Map<string, MarkdownIt>();

export function parserFor(f: FeatureSet): MarkdownIt {
  const key = JSON.stringify(f);
  let md = cache.get(key);
  if (!md) {
    md = createParser(f);
    cache.set(key, md);
    if (cache.size > 8) cache.delete(cache.keys().next().value!);
  }
  return md;
}
