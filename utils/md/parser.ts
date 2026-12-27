// Flavour profiles. Flavours genuinely conflict (single `~` is strikethrough
// on GitHub but subscript in Pandoc; `$` is math in some and a dollar sign in
// others), so each profile is a feature set, and every feature can be toggled.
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
import { admonitions, callouts, escapeHtml, fencedDivs, hashtags, headingIds, sourceLines, wikilinks } from "./plugins";

export const FEATURES = {
  html: { label: "Raw HTML", hint: "Inline HTML in the source (always sanitised)" },
  linkify: { label: "Autolinks", hint: "Bare URLs become links" },
  breaks: { label: "Line breaks", hint: "A single newline is a line break (Obsidian, GitHub comments)" },
  typographer: { label: "Smart typography", hint: "Curly quotes, dashes and ellipses" },
  tables: { label: "Tables", hint: "Pipe tables (GFM)" },
  strikethrough: { label: "Strikethrough", hint: "~~struck~~" },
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
  math: { label: "Math", hint: "$inline$, $$display$$, \\(…\\), ```math" },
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
    features: on(...GFM, "admonitions", "fencedDivs", "wikilinks", "hashtags", "comments", "mark", "subsup", "insert", "deflists", "abbr", "attrs", "spoiler"),
  },
  gfm: { label: "GitHub", hint: "GitHub Flavored Markdown with alerts, math and Mermaid", features: on(...GFM) },
  obsidian: {
    label: "Obsidian",
    hint: "Wiki links, embeds, callouts, tags, comments, highlights",
    features: on(...GFM, "breaks", "wikilinks", "hashtags", "comments", "mark"),
  },
  pandoc: {
    label: "Pandoc",
    hint: "Fenced divs, attributes, definition lists, sub/superscript, smart typography",
    features: on("html", "tables", "strikethrough", "tasklists", "footnotes", "fencedDivs", "subsup", "deflists", "attrs", "math", "typographer", "mermaid"),
  },
  mkdocs: {
    label: "MkDocs",
    hint: "Admonitions, attributes, abbreviations, highlights (Material for MkDocs)",
    features: on("html", "tables", "strikethrough", "tasklists", "footnotes", "admonitions", "mark", "insert", "subsup", "deflists", "abbr", "attrs", "emoji", "math", "mermaid"),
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
  md.linkify.set({ fuzzyEmail: false });

  md.use(sourceLines);
  if (f.attrs) md.use(attrs, { rule: ["heading", "inline", "fence", "table", "list", "block", "hr"] });
  if (f.tasklists) md.use(tasklist, { disabled: false, label: true });
  if (f.footnotes) md.use(footnote);
  if (f.callouts) md.use(callouts);
  if (f.admonitions) md.use(admonitions);
  if (f.fencedDivs) md.use(fencedDivs);
  if (f.wikilinks) md.use(wikilinks);
  if (f.hashtags) md.use(hashtags);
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
      delimiters: "all",
      mathFence: true,
      render: (content: string, display: boolean, env: Record<string, unknown>) => {
        env.hasMath = true;
        return display ? `<div class="math math-display">${escapeHtml(content)}</div>\n` : `<span class="math math-inline">${escapeHtml(content)}</span>`;
      },
    });
  }

  md.renderer.rules.fence = ((tokens: Token[], idx: number, _opts: unknown, env: { hasMermaid?: boolean; hasCode?: boolean; hasMath?: boolean }) => {
    const tok = tokens[idx]!;
    const { lang, title } = parseInfo(tok.info);
    const line = tok.attrGet("data-line");
    const lineAttr = line == null ? "" : ` data-line="${line}"`;
    if (f.math && (lang === "math" || lang === "latex" && tok.info.trim() === "latex math")) {
      env.hasMath = true;
      return `<div class="math math-display"${lineAttr}>${escapeHtml(tok.content)}</div>\n`;
    }
    if (f.mermaid && lang === "mermaid") {
      env.hasMermaid = true;
      return `<div class="mermaid-block"${lineAttr}><pre class="mermaid-src">${escapeHtml(tok.content)}</pre></div>\n`;
    }
    env.hasCode = true;
    const code = escapeHtml(tok.content);
    const langAttr = lang ? ` data-lang="${escapeHtml(lang)}"` : "";
    const cls = lang ? ` class="language-${escapeHtml(lang)}"` : "";
    const head = title ? `<div class="code-title">${escapeHtml(title)}</div>` : "";
    return `<div class="code-block"${lineAttr}${langAttr}>${head}<pre><code${cls}>${code}</code></pre></div>\n`;
  }) as RendererRule;
  md.renderer.rules.code_block = ((tokens: Token[], idx: number, _o: unknown, env: { hasCode?: boolean }) => {
    env.hasCode = true;
    const line = tokens[idx]!.attrGet("data-line");
    return `<div class="code-block"${line == null ? "" : ` data-line="${line}"`}><pre><code>${escapeHtml(tokens[idx]!.content)}</code></pre></div>\n`;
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
