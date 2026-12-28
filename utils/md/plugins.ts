// markdown-it plugins written for mdview: callouts (GitHub alerts and Obsidian
// callouts), MkDocs admonitions, Pandoc/Docusaurus fenced divs, wiki links and
// embeds, Obsidian comments and tags, heading ids, source line numbers.
import type { MarkdownIt, Token, StateCore, StateBlock, StateInline, RendererRule } from "markdown-it";
import { parseAttrs } from "@mdit/plugin-attrs";

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// ---------------------------------------------------------------- callouts ---

/** Canonical callout types and the aliases GitHub, Obsidian, MkDocs and Docusaurus use */
const CALLOUT_ALIASES: Record<string, string> = {
  note: "note",
  seealso: "note",
  abstract: "abstract",
  summary: "abstract",
  tldr: "abstract",
  info: "info",
  todo: "todo",
  tip: "tip",
  hint: "tip",
  important: "important",
  success: "success",
  check: "success",
  done: "success",
  question: "question",
  help: "question",
  faq: "question",
  warning: "warning",
  caution: "caution",
  attention: "warning",
  failure: "failure",
  fail: "failure",
  missing: "failure",
  danger: "danger",
  error: "danger",
  bug: "bug",
  example: "example",
  quote: "quote",
  cite: "quote",
};

export function calloutType(raw: string): string {
  return CALLOUT_ALIASES[raw.toLowerCase()] ?? "note";
}

export function isCalloutType(raw: string): boolean {
  return raw.toLowerCase() in CALLOUT_ALIASES;
}

function titleCase(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

export type CalloutMeta = {
  callout: string;
  /** Type as written, for the default title */
  label: string;
  title: string;
  fold: "" | "+" | "-";
};

/** Shared open/close HTML for callouts, admonitions and typed fenced divs */
export function calloutOpen(m: CalloutMeta, attrs = "", titleHtml?: string): string {
  const type = m.callout;
  // titles are parsed with the document (see calloutTitle): rendering them
  // separately with the document env would rerun its core rules (heading
  // list, footnote section) from inside the title
  const title = titleHtml ?? escapeHtml(titleCase(m.label));
  const head = `<span class="callout-icon" aria-hidden="true"></span><span class="callout-label">${title}</span>`;
  if (m.fold) {
    return `<details class="callout callout-${type}" data-callout="${type}"${m.fold === "+" ? " open" : ""}${attrs}><summary class="callout-title">${head}</summary><div class="callout-body">\n`;
  }
  return `<div class="callout callout-${type}" data-callout="${type}"${attrs}><div class="callout-title">${head}</div><div class="callout-body">\n`;
}

/**
 * A title as an inline token right after the opening token, so it is parsed in
 * document order (footnotes, abbreviations) and rendered by the opening rule
 */
function calloutTitleToken(state: StateBlock | StateCore, text: string, map: [number, number] | null, level: number): Token {
  const title = new state.Token("inline", "", 0);
  title.content = text;
  title.children = [];
  title.map = map;
  title.level = level;
  title.meta = { calloutTitle: true };
  return title;
}

const titleRules = new WeakSet<MarkdownIt>();

/** After inline parsing, title tokens stop being ordinary inline runs so the renderer leaves them to the opening rule */
function useCalloutTitles(md: MarkdownIt): void {
  if (titleRules.has(md)) return;
  titleRules.add(md);
  md.core.ruler.push("callout_titles", (state: StateCore) => {
    for (const tok of state.tokens) if (tok.type === "inline" && (tok.meta as { calloutTitle?: boolean } | null)?.calloutTitle) tok.type = "callout_title";
  });
  md.renderer.rules.callout_title = () => "";
}

/** The rendered title that follows an opening token, if it has one */
function titleAfter(
  tokens: Token[],
  idx: number,
  opts: unknown,
  env: unknown,
  self: { renderInline: (t: Token[], o: never, e: never) => string },
): string | undefined {
  const next = tokens[idx + 1];
  return next?.type === "callout_title" ? self.renderInline(next.children ?? [], opts as never, env as never) : undefined;
}

export function calloutClose(m: CalloutMeta): string {
  return m.fold ? "</div></details>\n" : "</div></div>\n";
}

const CALLOUT_RE = /^\[!([\w-]+)\]([+-]?)(?:[ \t]+(.*))?$/;

/** `> [!NOTE]` (GitHub) and `> [!tip]- Custom title` (Obsidian, foldable) */
export function callouts(md: MarkdownIt): void {
  md.core.ruler.before("inline", "callouts", (state: StateCore) => {
    const t = state.tokens;
    // matching close of every blockquote, in one pass
    const closeOf = new Map<number, number>();
    const open: number[] = [];
    for (let i = 0; i < t.length; i++) {
      if (t[i]!.type === "blockquote_open") open.push(i);
      else if (t[i]!.type === "blockquote_close") closeOf.set(open.pop()!, i);
    }
    // a new token list rather than splicing the old one: splicing inside the
    // loop was quadratic (thousands of marker-only callouts froze the tab)
    const out: Token[] = [];
    for (let i = 0; i < t.length; i++) {
      out.push(t[i]!);
      if (t[i]!.type !== "blockquote_open") continue;
      const p = t[i + 1];
      const inline = t[i + 2];
      if (p?.type !== "paragraph_open" || inline?.type !== "inline") continue;
      const nl = inline.content.indexOf("\n");
      const first = nl >= 0 ? inline.content.slice(0, nl) : inline.content;
      const m = CALLOUT_RE.exec(first.trim());
      if (!m) continue;
      const meta: CalloutMeta = {
        callout: calloutType(m[1]!),
        label: m[1]!,
        title: (m[3] ?? "").trim(),
        fold: m[2] as CalloutMeta["fold"],
      };
      t[i]!.meta = meta;
      const close = closeOf.get(i);
      if (close !== undefined) t[close]!.meta = meta;
      // parsed in document order, so a footnote referenced only in a title
      // still gets its definition at the bottom
      if (meta.title) out.push(calloutTitleToken(state, meta.title, t[i]!.map as [number, number] | null, t[i]!.level + 1));
      const rest = nl >= 0 ? inline.content.slice(nl + 1) : "";
      if (rest.trim()) inline.content = rest;
      else i += 3; // the paragraph held only the marker: leave it out
    }
    state.tokens = out;
  });
  useCalloutTitles(md);
  const open = md.renderer.rules.blockquote_open;
  const close = md.renderer.rules.blockquote_close;
  md.renderer.rules.blockquote_open = (tokens: Token[], idx: number, opts, env, self) => {
    const m = tokens[idx]!.meta as CalloutMeta | null;
    if (m?.callout) return calloutOpen(m, blockAttrs(tokens[idx]!), titleAfter(tokens, idx, opts, env, self));
    return open ? open(tokens, idx, opts, env, self) : self.renderToken(tokens, idx, opts);
  };
  md.renderer.rules.blockquote_close = (tokens: Token[], idx: number, opts, env, self) => {
    const m = tokens[idx]!.meta as CalloutMeta | null;
    if (m?.callout) return calloutClose(m);
    return close ? close(tokens, idx, opts, env, self) : self.renderToken(tokens, idx, opts);
  };
}

function lineAttr(token: Token): string {
  const v = token.attrGet("data-line");
  return v == null ? "" : ` data-line="${v}"`;
}

/** The token's id (`^block` refs, `{#id}`), which custom block renderers would otherwise drop */
export function idAttr(token: Token): string {
  const v = token.attrGet("id");
  return v == null ? "" : ` id="${escapeHtml(String(v))}"`;
}

/** id and source line for a block's outer element */
export function blockAttrs(token: Token): string {
  return idAttr(token) + lineAttr(token);
}

// ------------------------------------------------------------- admonitions ---

const ADMONITION_RE = /^(!!!|\?\?\?\+?)[ \t]+([\w-]+)(?:[ \t]+"(.*)")?[ \t]*$/;

/** MkDocs / Python-Markdown: `!!! note "Title"` and collapsible `???` / `???+`, body indented 4 spaces */
export function admonitions(md: MarkdownIt): void {
  md.block.ruler.before(
    "fence",
    "admonition",
    (state: StateBlock, startLine: number, endLine: number, silent: boolean) => {
      if (state.sCount[startLine]! - state.blkIndent >= 4) return false;
      const pos = state.bMarks[startLine]! + state.tShift[startLine]!;
      const m = ADMONITION_RE.exec(state.src.slice(pos, state.eMarks[startLine]));
      if (!m) return false;
      if (silent) return true;
      const base = state.sCount[startLine]!;
      let next = startLine + 1;
      for (; next < endLine; next++) {
        if (state.isEmpty(next)) continue;
        if (state.sCount[next]! < base + 4) break;
      }
      let last = next;
      while (last > startLine + 1 && state.isEmpty(last - 1)) last--;
      const marker = m[1]!;
      const meta: CalloutMeta = {
        callout: calloutType(m[2]!),
        label: m[2]!,
        title: m[3] ?? "",
        fold: marker === "!!!" ? "" : marker === "???+" ? "+" : "-",
      };
      // an explicit empty title ("") hides the title bar in MkDocs
      const open = state.push("admonition_open", "div", 1);
      open.meta = { ...meta, noTitle: m[3] === "" };
      open.map = [startLine, last];
      open.block = true;
      if (meta.title) state.tokens.push(calloutTitleToken(state, meta.title, [startLine, startLine + 1], state.level));
      const oldIndent = state.blkIndent;
      const oldParent = state.parentType;
      const oldMax = state.lineMax;
      state.blkIndent = base + 4;
      // "blockquote" lets nested lists and paragraphs terminate correctly
      state.parentType = "blockquote";
      state.lineMax = last;
      state.md.block.tokenize(state, startLine + 1, last);
      state.blkIndent = oldIndent;
      state.parentType = oldParent;
      state.lineMax = oldMax;
      const close = state.push("admonition_close", "div", -1);
      close.meta = open.meta;
      close.block = true;
      state.line = last;
      return true;
    },
    { alt: ["paragraph", "reference", "blockquote", "list"] },
  );
  useCalloutTitles(md);
  md.renderer.rules.admonition_open = (tokens: Token[], idx: number, opts, env, self) => {
    const m = tokens[idx]!.meta as unknown as CalloutMeta & {
      noTitle: boolean;
    };
    const html = calloutOpen(m, blockAttrs(tokens[idx]!), titleAfter(tokens, idx, opts, env, self));
    return m.noTitle && !m.fold ? html.replace(/<div class="callout-title">[\s\S]*?<\/div>/, "") : html;
  };
  md.renderer.rules.admonition_close = (tokens: Token[], idx: number) => calloutClose(tokens[idx]!.meta as unknown as CalloutMeta);
}

// ------------------------------------------------------------ fenced divs ---

/**
 * A `:::` line: the colon count and the text after it, trailing colons and
 * spaces trimmed. Plain string code: the regex this replaced backtracked
 * cubically on a long line of spaces and colons.
 */
function colonFence(line: string): { len: number; rest: string } | null {
  let n = 0;
  while (line.charCodeAt(n) === 0x3a) n++;
  if (n < 3) return null;
  let end = line.length;
  while (end > n && (line[end - 1] === ":" || /\s/.test(line[end - 1]!))) end--;
  return { len: n, rest: line.slice(n, end).trim() };
}

/** A code fence line (indent already removed): its character, length and whether it can close a fence */
export function codeFence(line: string): { ch: string; len: number; bare: boolean } | null {
  const c = line[0];
  if (c !== "`" && c !== "~") return null;
  let n = 0;
  while (line[n] === c) n++;
  if (n < 3) return null;
  const info = line.slice(n);
  // a backtick fence's info string may not contain backticks
  if (c === "`" && info.includes("`")) return null;
  return { ch: c, len: n, bare: info.trim() === "" };
}

/** Whether `line` closes the code fence `open` (CommonMark: same character, at least as long, no info string) */
function closesFence(open: { ch: string; len: number }, line: string): boolean {
  const f = codeFence(line);
  return !!f && f.bare && f.ch === open.ch && f.len >= open.len;
}

/**
 * Pandoc `::: {.class #id}` / `::: warning` and Docusaurus `:::tip Title`.
 * A known callout type renders as a callout; anything else as a div with classes.
 */
export function fencedDivs(md: MarkdownIt): void {
  md.block.ruler.before(
    "fence",
    "fenced_div",
    (state: StateBlock, startLine: number, endLine: number, silent: boolean) => {
      if (state.sCount[startLine]! - state.blkIndent >= 4) return false;
      const pos = state.bMarks[startLine]! + state.tShift[startLine]!;
      const line = state.src.slice(pos, state.eMarks[startLine]);
      const om = colonFence(line);
      if (!om || !om.rest) return false; // an opening fence needs a class or type
      if (silent) return true;
      // find the matching closing fence, counting nested fenced divs; a `:::`
      // inside a code block is code, not a fence
      let depth = 1;
      let code: { ch: string; len: number } | null = null;
      let next = startLine + 1;
      for (; next < endLine; next++) {
        const p = state.bMarks[next]! + state.tShift[next]!;
        if (state.sCount[next]! < state.blkIndent) break;
        const l = state.src.slice(p, state.eMarks[next]);
        const indented = state.sCount[next]! - state.blkIndent >= 4;
        if (code) {
          if (!indented && closesFence(code, l)) code = null;
          continue;
        }
        if (indented) continue;
        const cf = codeFence(l);
        if (cf) {
          code = cf;
          continue;
        }
        const m = colonFence(l);
        if (!m) continue;
        if (m.rest) depth++;
        else if (--depth === 0) break;
      }
      const params = om.rest;
      const open = state.push("fenced_div_open", "div", 1);
      open.info = params;
      open.map = [startLine, next];
      open.block = true;
      const head = parseDivParams(params);
      if (head.type && head.title) state.tokens.push(calloutTitleToken(state, head.title, [startLine, startLine + 1], state.level));
      const oldParent = state.parentType;
      const oldMax = state.lineMax;
      state.parentType = "blockquote";
      state.lineMax = next;
      state.md.block.tokenize(state, startLine + 1, next);
      state.parentType = oldParent;
      state.lineMax = oldMax;
      const close = state.push("fenced_div_close", "div", -1);
      close.info = params;
      close.block = true;
      state.line = Math.min(next + 1, endLine);
      return true;
    },
    { alt: ["paragraph", "reference", "blockquote", "list"] },
  );
  useCalloutTitles(md);
  const parse = parseDivParams;
  md.renderer.rules.fenced_div_open = (tokens: Token[], idx: number, opts, env, self) => {
    const p = parse(tokens[idx]!.info);
    const ownId = p.id ? ` id="${escapeHtml(p.id)}"` : idAttr(tokens[idx]!);
    if (p.type) {
      const meta: CalloutMeta = {
        callout: calloutType(p.type),
        label: p.type,
        title: p.title,
        fold: "",
      };
      return calloutOpen(meta, ownId + lineAttr(tokens[idx]!), titleAfter(tokens, idx, opts, env, self));
    }
    const cls = p.classes.map(escapeHtml).join(" ");
    return `<div class="fenced-div ${cls}"${ownId}${lineAttr(tokens[idx]!)}>\n`;
  };
  md.renderer.rules.fenced_div_close = (tokens: Token[], idx: number) => {
    const p = parse(tokens[idx]!.info);
    return p.type ? "</div></div>\n" : "</div>\n";
  };
}

/** `{.class #id} Title`, `warning Title` or `tip[Title]` */
function parseDivParams(params: string) {
  let type = "";
  let title = "";
  const classes: string[] = [];
  let id = "";
  const braced = /^\{([^}]*)\}\s*(.*)$/.exec(params);
  if (braced) {
    for (const part of braced[1]!.split(/\s+/)) {
      if (part.startsWith(".")) classes.push(part.slice(1));
      else if (part.startsWith("#")) id = part.slice(1);
    }
    title = braced[2] ?? "";
  } else {
    const m = /^([\w-]+)\s*(.*)$/.exec(params);
    if (m) {
      classes.push(m[1]!);
      title = m[2] ?? "";
    }
  }
  // Docusaurus: `:::tip[Title]`
  const bt = /^\[(.*)\]$/.exec(title);
  if (bt) title = bt[1]!;
  type = classes.find(isCalloutType) ?? "";
  return { type, title, classes, id };
}

// ------------------------------------------------------------- wiki links ---

const IMG_EXT = /\.(png|jpe?g|gif|webp|avif|svg|bmp|apng)$/i;

/** `[[Page]]`, `[[Page#Heading|alias]]`, `![[image.png|300]]`, `![[Note]]` (Obsidian, Foam, Roam-style) */
export function wikilinks(md: MarkdownIt): void {
  md.inline.ruler.before("link", "wikilink", (state: StateInline, silent: boolean) => {
    const src = state.src;
    let pos = state.pos;
    const embed = src.charCodeAt(pos) === 0x21; /* ! */
    if (embed) pos++;
    if (src.charCodeAt(pos) !== 0x5b || src.charCodeAt(pos + 1) !== 0x5b) return false;
    // bounded, so a long run of `[[` without `]]` stays linear
    const end = src.slice(0, Math.min(state.posMax, pos + 2 + 1024)).indexOf("]]", pos + 2);
    if (end < 0) return false;
    const inner = src.slice(pos + 2, end);
    if (!inner.trim() || inner.includes("\n") || inner.includes("[[")) return false;
    if (!silent) {
      const bar = inner.indexOf("|");
      const target = (bar >= 0 ? inner.slice(0, bar) : inner).trim();
      const alias = bar >= 0 ? inner.slice(bar + 1).trim() : "";
      const token = state.push("wikilink", "", 0);
      token.meta = { target, alias, embed };
    }
    state.pos = end + 2;
    return true;
  });
  md.renderer.rules.wikilink = (tokens: Token[], idx: number) => {
    const { target, alias, embed } = tokens[idx]!.meta as {
      target: string;
      alias: string;
      embed: boolean;
    };
    const t = escapeHtml(target);
    const pageOf = (s: string) => s.split("#")[0]!;
    if (embed && IMG_EXT.test(pageOf(target))) {
      // Obsidian sizes: |300 or |300x200; anything else is alt text
      const size = /^(\d+)(?:x(\d+))?$/.exec(alias);
      const w = size ? ` width="${size[1]}"` : "";
      const h = size?.[2] ? ` height="${size[2]}"` : "";
      const alt = escapeHtml(size ? pageOf(target) : alias || pageOf(target));
      return `<img data-wikiembed="${t}" alt="${alt}"${w}${h}>`;
    }
    if (embed) return `<span class="wikiembed" data-wikiembed-note="${t}">${escapeHtml(alias || target)}</span>`;
    // [[#Local]] is a heading on this page: no page name to separate
    const label = alias || (target.startsWith("#") ? target.slice(1).replace(/^\^/, "") : target.replace(/#\^?/, " › "));
    return `<a class="wikilink" data-wikilink="${t}" href="#">${escapeHtml(label)}</a>`;
  };
}

// --------------------------------------------------------------- comments ---

/**
 * Obsidian `%% hidden %%` comments, inline or spanning lines. Code (fenced,
 * indented, inline, raw <pre>/<code>), math, link destinations and URLs are
 * left alone, so `a %% b` in backticks or `$x %% y$` stays as written. Every newline is kept, so line numbers stay aligned with
 * the source (task checkboxes and scroll sync rely on that).
 */
export function stripObsidianComments(src: string, opts: { math?: boolean; mathBrackets?: boolean } = {}): string {
  if (!src.includes("%%")) return src;
  const math = opts.math ?? true;
  const brackets = opts.mathBrackets ?? true;
  const n = src.length;
  let out = "";
  let i = 0;
  let inComment = false;
  // end of the current paragraph (next blank line): spans and inline math never cross it
  let paraEnd = -1;
  const paragraphEnd = (from: number) => {
    if (from > paraEnd) {
      const re = /\n[ \t]*\r?\n/g;
      re.lastIndex = from;
      const m = re.exec(src);
      paraEnd = m ? m.index : n;
    }
    return paraEnd;
  };
  // a failed search for a closer stays failed for the rest of that paragraph;
  // remembering it keeps many unmatched openers linear
  const failed = new Map<string, number>();
  const findCloser = (key: string, from: number, find: (from: number, end: number) => number) => {
    const end = paragraphEnd(from);
    if ((failed.get(key) ?? -1) >= from) return -1;
    const at = find(from, end);
    if (at < 0) failed.set(key, end);
    return at;
  };
  const isSpace = (c: string | undefined) => c === undefined || c === " " || c === "\t" || c === "\n" || c === "\r";
  let lower: string | null = null;
  // indented code: 4+ columns after a blank line, outside a list (where the
  // same indent is just item content)
  let prevBlank = true;
  let inIndented = false;
  let inList = false;

  while (i < n) {
    if (inComment) {
      const j = src.indexOf("%%", i);
      const stop = j < 0 ? n : j;
      // drop the comment but keep its line breaks
      for (let k = i; k < stop; k++) if (src[k] === "\n") out += "\n";
      if (j < 0) break;
      inComment = false;
      i = j + 2;
      continue;
    }
    const atLineStart = i === 0 || src[i - 1] === "\n";
    if (atLineStart) {
      const eol = src.indexOf("\n", i);
      const lineEnd = eol < 0 ? n : eol;
      const line = src.slice(i, lineEnd);
      const indent = FENCE_PREFIX.exec(line)![0].length;
      const open = codeFence(line.slice(indent));
      const blank = !line.trim();
      const cols = /^[ \t]*/.exec(line)![0].replace(/\t/g, "    ").length;
      if (!blank && cols < 4) {
        if (LIST_ITEM.test(line)) inList = true;
        else if (prevBlank) inList = false;
      }
      const indented: boolean = !blank && cols >= 4 && (prevBlank || inIndented) && !inList;
      inIndented = indented || (inIndented && blank);
      prevBlank = blank;
      if (indented) {
        const k = eol < 0 ? n : eol + 1;
        out += src.slice(i, k);
        i = k;
        continue;
      }
      if (open) {
        // copy the fenced block verbatim through its closing fence
        let k = eol < 0 ? n : eol + 1;
        while (k < n) {
          const e = src.indexOf("\n", k);
          const le = e < 0 ? n : e;
          const l = src.slice(k, le).replace(/\r$/, "");
          const ind = FENCE_PREFIX.exec(l)![0].length;
          k = e < 0 ? n : e + 1;
          if (closesFence(open, l.slice(ind))) break;
        }
        out += src.slice(i, k);
        i = k;
        continue;
      }
    }
    const c = src[i]!;
    if (c === "\\") {
      const d = src[i + 1];
      if (brackets && math && (d === "(" || d === "[")) {
        const close = d === "(" ? "\\)" : "\\]";
        const at = findCloser(close, i + 2, (f, e) => {
          const j = src.indexOf(close, f);
          return j >= 0 && j < e ? j : -1;
        });
        if (at >= 0) {
          out += src.slice(i, at + 2);
          i = at + 2;
          continue;
        }
      }
      // an escaped character never opens code, math or a comment
      out += src.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (c === "`") {
      let len = 1;
      while (src[i + len] === "`") len++;
      const run = "`".repeat(len);
      const at = findCloser(run, i + len, (f, e) => {
        let j = f;
        for (;;) {
          j = src.indexOf(run, j);
          if (j < 0 || j >= e) return -1;
          let k = j + len;
          if (src[k] !== "`" && src[j - 1] !== "`") return j;
          while (src[k] === "`") k++;
          j = k;
        }
      });
      if (at >= 0) {
        out += src.slice(i, at + len);
        i = at + len;
      } else {
        out += run;
        i += len;
      }
      continue;
    }
    if (c === "$" && math) {
      if (src[i + 1] === "$") {
        const at = findCloser("$$", i + 2, (f, e) => {
          const j = src.indexOf("$$", f);
          return j >= 0 && j < e ? j : -1;
        });
        if (at >= 0) {
          out += src.slice(i, at + 2);
          i = at + 2;
          continue;
        }
        out += "$$";
        i += 2;
        continue;
      }
      // flanking rules as in Pandoc: `$5 and $6` is not math, and neither is
      // a `$` inside a word or path (`http://x/$foo`)
      if (!isSpace(src[i + 1]) && !/[A-Za-z0-9/]/.test(src[i - 1] ?? "")) {
        const at = findCloser("$", i + 1, (f, e) => {
          for (let j = src.indexOf("$", f); j >= 0 && j < e; j = src.indexOf("$", j + 1)) {
            if (src[j - 1] === "\\" || isSpace(src[j - 1]) || src[j + 1] === "$") continue;
            if (/\d/.test(src[j + 1] ?? "")) continue;
            return j;
          }
          return -1;
        });
        if (at >= 0) {
          out += src.slice(i, at + 1);
          i = at + 1;
          continue;
        }
      }
      out += "$";
      i++;
      continue;
    }
    if (c === "<") {
      // raw <pre>/<code> keeps its content; so does an autolink <https://…>
      HTML_CODE.lastIndex = i;
      const tag = HTML_CODE.exec(src);
      if (tag) {
        lower ??= src.toLowerCase();
        const close = `</${tag[1]!.toLowerCase()}>`;
        // a <pre> may span blank lines; a missing closer is remembered for the whole text
        const at = (failed.get(close) ?? -1) >= i ? -1 : lower.indexOf(close, i + 1);
        if (at < 0) failed.set(close, n);
        if (at >= 0) {
          out += src.slice(i, at + close.length);
          i = at + close.length;
          continue;
        }
      }
      AUTOLINK.lastIndex = i;
      const auto = AUTOLINK.exec(src);
      if (auto) {
        out += auto[0];
        i += auto[0].length;
        continue;
      }
    }
    if (c === "]") {
      LINK_DEST.lastIndex = i;
      const dest = LINK_DEST.exec(src);
      if (dest) {
        out += dest[0];
        i += dest[0].length;
        continue;
      }
    }
    if (c === ":" && /[A-Za-z][A-Za-z0-9+.-]*$/.test(src.slice(Math.max(0, i - 32), i))) {
      BARE_URL.lastIndex = i;
      const url = BARE_URL.exec(src);
      if (url) {
        out += url[0];
        i += url[0].length;
        continue;
      }
    }
    if (c === "%" && src[i + 1] === "%") {
      inComment = true;
      i += 2;
      continue;
    }
    if (c === "\n") {
      out += c;
      i++;
      continue;
    }
    // copy plain text up to the next character that matters
    PLAIN_STOP.lastIndex = i + 1;
    const next = PLAIN_STOP.exec(src);
    const j = next ? next.index : n;
    out += src.slice(i, j);
    i = j;
  }
  return out;
}

/** Blockquote markers and up to three spaces before a code fence */
const FENCE_PREFIX = /^(?: {0,3}>[ \t]?)*[ ]{0,3}/;
const PLAIN_STOP = /[\\`$%\n<\]:]/g;
const LIST_ITEM = /^ {0,3}(?:>[ \t]?)*[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;
const HTML_CODE = /<(pre|code)(?=[\s>])/iy;
const AUTOLINK = /<[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*>/y;
/** `](dest)`: a destination may hold one level of balanced parentheses */
const LINK_DEST = /\]\((?:<[^>\n]*>|[^\s()]*(?:\([^\s()]*\)[^\s()]*)*)/y;
const BARE_URL = /:\/\/[^\s<]*/y;

// ------------------------------------------------------------------- tags ---

const TAG_RE = /#([\p{L}\p{N}_\-/]+)/uy;

/** Obsidian `#tag` and `#nested/tag` (not headings, not `#123`) */
/** `{.c #id k=v k="a b"}`: what the attrs plugin reads as attributes */
const ATTRS_BODY = /^\s*(?:(?:\.{1,2}[^\s{}"=.][^\s{}"=]*|#[^\s{}"=]+|[^\s{}"=.#][^\s{}"=]*(?:=(?:"(?:[^"\\]|\\.)*"|[^\s{}"]+))?)(?:\s+|(?=\s*$)))+\s*$/;

const LINE_END = /[ \t]*(?:\n|$)/y;

let attrsRanges: { state: StateInline | null; src: string; ranges: number[] } = { state: null, src: "", ranges: [] };

/**
 * Where the attrs blocks of an inline's source are, as [open, close, …]
 * offsets: a `{…}` on one line whose body reads as attributes and which the
 * attrs plugin would take, i.e. right after an element (`*a*{.c}`) or at the
 * end of the line (`# H {.c #id}`). One pass, cached for the inline.
 */
function attrsBlocks(state: StateInline): number[] {
  if (attrsRanges.state === state && attrsRanges.src === state.src) return attrsRanges.ranges;
  const src = state.src;
  const ranges: number[] = [];
  const stop = /[{}\n]/g;
  let i = 0;
  for (;;) {
    const open = src.indexOf("{", i);
    if (open < 0) break;
    stop.lastIndex = open + 1;
    const m = stop.exec(src);
    if (!m) break;
    if (m[0] !== "}") {
      i = m[0] === "{" ? m.index : m.index + 1;
      continue;
    }
    const close = m.index;
    i = close + 1;
    const attached = open > 0 && !/\s/.test(src[open - 1]!);
    LINE_END.lastIndex = close + 1;
    const atEnd = LINE_END.test(src);
    if ((attached || atEnd) && ATTRS_BODY.test(src.slice(open + 1, close))) ranges.push(open, close);
  }
  attrsRanges = { state, src, ranges };
  return ranges;
}

/** Whether pos falls inside one of the [open, close] ranges (sorted, disjoint) */
function inRanges(ranges: number[], pos: number): boolean {
  let lo = 0;
  let hi = ranges.length / 2 - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (pos < ranges[2 * mid]!) hi = mid - 1;
    else if (pos > ranges[2 * mid + 1]!) lo = mid + 1;
    else return true;
  }
  return false;
}

export function hashtags(md: MarkdownIt, opts: { attrs?: boolean } = {}): void {
  md.inline.ruler.push("hashtag", (state: StateInline, silent: boolean) => {
    const pos = state.pos;
    if (state.src.charCodeAt(pos) !== 0x23) return false;
    const prev = pos > 0 ? state.src[pos - 1]! : " ";
    if (!/[\s([]/.test(prev)) return false;
    // `{.c #id}` is an id for the attrs plugin, not a tag
    if (opts.attrs && inRanges(attrsBlocks(state), pos)) return false;
    TAG_RE.lastIndex = pos;
    const m = TAG_RE.exec(state.src);
    if (!m || /^[\d/]+$/.test(m[1]!)) return false;
    if (!silent) {
      const t = state.push("hashtag", "", 0);
      t.content = m[1]!;
    }
    state.pos += m[0].length;
    return true;
  });
  md.renderer.rules.hashtag = (tokens: Token[], idx: number) => `<span class="tag">#${escapeHtml(tokens[idx]!.content)}</span>`;
}

// ------------------------------------------------------------ heading ids ---

/** GitHub-style slugs: lower case, punctuation dropped, spaces to hyphens, Unicode letters kept */
export function slugify(text: string): string {
  return (
    text
      .trim()
      .toLowerCase()
      .replace(/<[^<>]*>/g, "")
      .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
      .replace(/\s/g, "-") || "section"
  );
}

export interface Heading {
  level: number;
  id: string;
  text: string;
  line: number;
}

function inlineText(tokens: Token[] | null): string {
  if (!tokens) return "";
  return tokens
    .map((t) => {
      if (t.type === "text" || t.type === "code_inline" || t.type === "emoji") return t.content;
      if (t.type === "math_inline" || t.type === "math_inline_double") return t.content;
      if (t.type === "wikilink") return (t.meta as { alias: string; target: string }).alias || (t.meta as { target: string }).target;
      if (t.children) return inlineText(t.children);
      return "";
    })
    .join("");
}

/** Ids on every heading (keeping `{#custom}` ids), collected into env.headings */
export function headingIds(md: MarkdownIt): void {
  md.core.ruler.push("heading_ids", (state: StateCore) => {
    const used = new Map<string, number>();
    const headings: Heading[] = [];
    const t = state.tokens;
    for (let i = 0; i < t.length; i++) {
      const tok = t[i]!;
      if (tok.type !== "heading_open") continue;
      const text = inlineText(t[i + 1]?.children ?? null).trim();
      let id = String(tok.attrGet("id") ?? slugify(text));
      const n = used.get(id);
      if (n !== undefined) {
        let k = n + 1;
        while (used.has(`${id}-${k}`)) k++;
        used.set(id, k);
        id = `${id}-${k}`;
      }
      used.set(id, 0);
      tok.attrSet("id", id);
      const line = Number(tok.attrGet("data-line") ?? tok.map?.[0] ?? 0);
      headings.push({ level: Number(tok.tag.slice(1)), id, text, line });
    }
    (state.env as { headings?: Heading[] }).headings = headings;
  });
}

// ----------------------------------------------------------- line numbers ---

/** data-line on block-level tokens, offset by the front matter, for editor scroll sync */
export function sourceLines(md: MarkdownIt): void {
  md.core.ruler.after("block", "source_lines", (state: StateCore) => {
    const offset = (state.env as { lineOffset?: number }).lineOffset ?? 0;
    for (const tok of state.tokens) {
      if (tok.map && tok.nesting !== -1 && tok.level === 0) tok.attrSet("data-line", String(tok.map[0] + offset));
    }
  });
}

// ------------------------------------------------------------- task lines ---

/**
 * data-task-line on each task checkbox: the source line of its `[ ]`, offset
 * by the front matter. Toggling edits exactly that line, so lines that only
 * look like tasks (in code, comments or HTML) can never be hit.
 */
export function taskLines(md: MarkdownIt): void {
  md.core.ruler.after("task_list", "task_lines", (state: StateCore) => {
    const env = state.env as { lineOffset?: number; rawBody?: string };
    const offset = env.lineOffset ?? 0;
    let lines: string[] | null = null;
    for (const tok of state.tokens) {
      if (tok.type !== "inline" || !tok.map || !tok.children) continue;
      const box = tok.children.slice(0, 2).find((c) => c.type === "checkbox_input");
      if (!box) continue;
      // the source line as written (before %% comments were stripped), so a
      // click can confirm the line still holds this task. A task that only
      // appears once a comment is removed (`end %% - [ ] x`) cannot be edited
      // in place, so it gets no line and stays read-only
      lines ??= (env.rawBody ?? state.src).split("\n");
      const key = taskLineKey(lines[tok.map[0]] ?? "");
      if (!key) continue;
      box.attrSet("data-task-line", String(tok.map[0] + offset));
      box.attrSet("data-task-key", key);
    }
  });
}

/** A container marker before a task box: list item, definition (`:`) or footnote label (`[^1]:`), then a space */
const TASK_MARKER = /(?:[-*+:]|\d{1,9}[.)]|\[\^[^\]\s]{1,200}\]:)(?=[ \t])/y;

/**
 * Where the `[ ]` of a task starts on a source line, or -1. Before it may come
 * any mix of whitespace, `>` and container markers (`> - `, `- > - `,
 * `:   - `, `[^1]: - `). Plain string code, so a long line cannot backtrack.
 */
function taskBox(l: string): number {
  let i = 0;
  for (;;) {
    while (l[i] === " " || l[i] === "\t") i++;
    if (l[i] === ">") {
      i++;
      continue;
    }
    if (l[i] === "[" && l[i + 1] !== "^") break;
    TASK_MARKER.lastIndex = i;
    const m = TASK_MARKER.exec(l);
    if (!m) return -1;
    i += m[0].length;
  }
  return " xX\u00a0".includes(l[i + 1] ?? "") && l[i + 1] !== undefined && l[i + 2] === "]" ? i : -1;
}

/**
 * A short fingerprint of a task's source line, the same checked or not
 * (FNV-1a of the line with its box blanked), or "" if the line holds no task
 */
export function taskLineKey(line: string): string {
  const l = line.replace(/\r$/, "");
  const box = taskBox(l);
  if (box < 0) return "";
  const s = l.slice(0, box + 1) + " " + l.slice(box + 2);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

/**
 * The source with the task on `line` checked or unchecked, or null when the
 * task cannot be found. `key` (data-task-key) is the fingerprint of the line
 * the preview rendered: the preview lags behind typing, so when the line no
 * longer holds that task, the nearest line within 50 that does is used (lines
 * typed or deleted above); none means the task itself changed. Keeps `\r\n`
 * line endings and blockquote prefixes.
 */
export function toggleTaskLine(src: string, line: number, checked: boolean, key?: string): string | null {
  const lines = src.split("\n");
  // a candidate is the same task, still in the state the click changes it
  // from: with two identical tasks a stale line number may land on the twin
  // that is already in the new state, and must not count as done
  const ok = (i: number) => {
    const l = lines[i];
    if (l == null) return false;
    const box = taskBox(l);
    if (box < 0 || /[xX]/.test(l[box + 1]!) === checked) return false;
    return !key || taskLineKey(l) === key;
  };
  let at = ok(line) ? line : -1;
  for (let d = 1; key && at < 0 && d <= 50; d++) {
    if (ok(line - d)) at = line - d;
    else if (ok(line + d)) at = line + d;
  }
  if (at < 0) return null;
  const l = lines[at]!;
  const box = taskBox(l);
  lines[at] = l.slice(0, box + 1) + (checked ? "x" : " ") + l.slice(box + 2);
  return lines.join("\n");
}

// --------------------------------------------------------- block references ---

const BLOCK_ID = /(?:^|[ \t])\^([A-Za-z0-9-]+)[ \t]*$/;

/**
 * Obsidian block ids: `text ^blk` at the end of a paragraph or list item is
 * hidden and gives that block the id `^blk` (the caret keeps it apart from
 * heading slugs). A `^blk` paragraph on its own names the block before it.
 */
function hasOwnId(tok: Token): boolean {
  return tok.attrGet("id") != null || (tok.type === "fenced_div_open" && !!parseDivParams(tok.info).id);
}

export function blockRefs(md: MarkdownIt): void {
  md.core.ruler.push("block_refs", (state: StateCore) => {
    const t = state.tokens;
    // one forward pass into a new list. prev[level] is the last finished block
    // at that level (its opening token), so "the block before" is O(1); the
    // old walk back and splice made `^x` paragraphs quadratic
    const out: Token[] = [];
    const open: Token[] = [];
    const prev: (Token | null)[] = [];
    const keep = (tok: Token) => {
      out.push(tok);
      if (tok.nesting === 1) {
        open.push(tok);
        prev[tok.level + 1] = null; // a new container: no sibling before its first child
      } else if (tok.nesting === -1) prev[tok.level] = open.pop() ?? null;
      else if (tok.block && tok.type !== "inline") prev[tok.level] = tok;
    };
    for (let i = 0; i < t.length; i++) {
      const p = t[i]!;
      const tok = t[i + 1];
      const last = tok?.children?.[tok.children.length - 1];
      const m = p.type === "paragraph_open" && tok?.type === "inline" && last?.type === "text" ? BLOCK_ID.exec(last.content) : null;
      if (!m) {
        keep(p);
        continue;
      }
      const id = `^${m[1]}`;
      if (tok!.children!.length === 1 && last!.content.trim() === id) {
        // a `^id` paragraph on its own names the block before it, and goes
        const target = prev[p.level];
        if (target && hasOwnId(target)) {
          // the block is named already (`text ^a`, `{#x}`): keep the line as text
          keep(p);
          continue;
        }
        if (target) {
          target.attrSet("id", id);
          i += 2;
          continue;
        }
      }
      last!.content = last!.content.slice(0, m.index).replace(/[ \t]+$/, "");
      const li = out[out.length - 1];
      // a tight list hides its paragraphs, so the item carries the id
      (p.hidden && li?.type === "list_item_open" ? li : p).attrSet("id", id);
      keep(p);
    }
    state.tokens = out;
  });
}

// ------------------------------------------------------ GitHub extensions ---

// failure memos are keyed by the inline state object: comparing source strings
// would itself cost O(n) per call when two documents have the same length
let tildeFail: { state: StateInline | null; from: number; to: number } = { state: null, from: 0, to: -1 };

/** GitHub's single-tilde strikethrough, `~struck~` (Pandoc reads it as subscript, so it is a separate feature) */
export function singleTilde(md: MarkdownIt): void {
  md.inline.ruler.before("strikethrough", "tilde_single", (state: StateInline, silent: boolean) => {
    const src = state.src;
    const start = state.pos;
    if (src.charCodeAt(start) !== 0x7e || src.charCodeAt(start - 1) === 0x7e) return false;
    let run = 1;
    while (src.charCodeAt(start + run) === 0x7e) run++;
    if (run >= 3) {
      // GitHub strikes only with one or two tildes: `~~~c~~~` stays text
      if (!silent) state.pending += src.slice(start, start + run);
      state.pos = start + run;
      return true;
    }
    if (run === 2) return false;
    // a tilde followed by a space cannot open
    if (start + 1 >= state.posMax || /\s/.test(src[start + 1]!)) return false;
    // closers do not depend on the opener, so a failed search stays failed
    if (tildeFail.state === state && start >= tildeFail.from && start < tildeFail.to) return false;
    let end = -1;
    for (let j = src.indexOf("~", start + 1); j >= 0 && j < state.posMax; j = src.indexOf("~", j + 1)) {
      if (src[j + 1] === "~") {
        while (src[j + 1] === "~") j++;
        continue;
      }
      // one preceded by a space cannot close; a closer pairs with the nearest
      // opener, so meeting another opener first means this one stays text
      if (!/\s/.test(src[j - 1]!)) {
        end = j;
        break;
      }
      if (j + 1 < state.posMax && !/\s/.test(src[j + 1]!)) return false;
    }
    if (end < 0) {
      tildeFail = { state, from: start, to: state.posMax };
      return false;
    }
    if (!silent) {
      const oldMax = state.posMax;
      state.pos = start + 1;
      state.posMax = end;
      state.push("s_open", "s", 1).markup = "~";
      state.md.inline.tokenize(state);
      state.push("s_close", "s", -1).markup = "~";
      state.posMax = oldMax;
    }
    state.pos = end + 1;
    return true;
  });
}

/**
 * GitHub autolinks only URLs with a scheme and `www.` hosts; linkify-it's
 * fuzzy matching would also link `example.org` or `file.md`
 */
type LinkMatch = { index: number; lastIndex: number; raw: string; text: string; url: string };

/**
 * linkify-it keeps `~` and `=` in a URL, so `~~https://s.com~~` became a link
 * to `https://s.com~~` and the strikethrough was lost. A trailing run of them
 * closes a marker instead (GitHub does this for `~`). For `=` only a run of
 * two or more, and only when `==mark==` is on: a single `=` ends many real
 * URLs (`?a=`, base64 padding)
 */
function trimLinkTail(md: MarkdownIt, mark: boolean): void {
  const tail = mark ? /(?:~|={2,})+$/ : /~+$/;
  const trim = <T extends LinkMatch | null>(m: T): T | null => {
    if (!m) return m;
    const n = tail.exec(m.raw)?.[0].length ?? 0;
    if (!n) return m;
    if (n >= m.text.length) return null;
    m.raw = m.raw.slice(0, -n);
    m.text = m.text.slice(0, -n);
    m.url = m.url.slice(0, -n);
    m.lastIndex -= n;
    return m;
  };
  const lf = md.linkify as unknown as { match(s: string): LinkMatch[] | null; matchAtStart(s: string): LinkMatch | null };
  const match = lf.match.bind(lf);
  const atStart = lf.matchAtStart.bind(lf);
  lf.match = (s) => {
    const all = (match(s) ?? []).map(trim).filter((m): m is LinkMatch => !!m);
    return all.length ? all : null;
  };
  lf.matchAtStart = (s) => trim(atStart(s));
}

export function strictLinkify(md: MarkdownIt, opts: { mark?: boolean } = {}): void {
  trimLinkTail(md, !!opts.mark);
  md.core.ruler.after("linkify", "linkify_strict", (state: StateCore) => {
    for (const tok of state.tokens) {
      const ch = tok.children;
      if (tok.type !== "inline" || !ch) continue;
      // a new children list, only if something changes: splicing in place
      // was quadratic on a paragraph of many bare domains
      let out: Token[] | null = null;
      for (let k = 0; k < ch.length; k++) {
        const c = ch[k]!;
        const text = ch[k + 1]?.type === "text" ? ch[k + 1]!.content : "";
        const drop =
          c.type === "link_open" &&
          c.markup === "linkify" &&
          ch[k + 2]?.type === "link_close" &&
          !/^(?:[a-z][a-z0-9+.-]*:|www\.)/i.test(text) &&
          !/^[^\s@]+@[^\s@]+$/.test(text);
        if (!drop) {
          out?.push(c);
          continue;
        }
        out ??= ch.slice(0, k);
        const plain = new state.Token("text", "", 0);
        plain.content = text;
        out.push(plain);
        k += 2;
      }
      if (out) tok.children = out;
    }
  });
}

let dmathFail: { state: StateInline | null; from: number; to: number } = { state: null, from: 0, to: -1 };

/** `$$…$$` in the middle of a line: display math, as Pandoc and Obsidian render it */
export function inlineDisplayMath(md: MarkdownIt, render: (tex: string, env: Record<string, unknown>) => string): void {
  md.inline.ruler.before("math_inline_dollar", "math_inline_double", (state: StateInline, silent: boolean) => {
    const src = state.src;
    const start = state.pos;
    if (src.charCodeAt(start) !== 0x24 || src.charCodeAt(start + 1) !== 0x24) return false;
    if (dmathFail.state === state && start >= dmathFail.from && start < dmathFail.to) return false;
    const end = src.indexOf("$$", start + 2);
    if (end < 0 || end + 2 > state.posMax) {
      dmathFail = { state, from: start, to: state.posMax };
      return false;
    }
    const content = src.slice(start + 2, end);
    if (!content.trim()) return false;
    if (!silent) {
      const tok = state.push("math_inline_double", "math", 0);
      tok.markup = "$$";
      tok.content = content;
    }
    state.pos = end + 2;
    return true;
  });
  md.renderer.rules.math_inline_double = (tokens: Token[], idx: number, _o, env) => render(tokens[idx]!.content, env as Record<string, unknown>);
}

/** Odd number of backslashes right before `pos` (from `min` on): the character at `pos` is escaped */
function escapedAt(src: string, pos: number, min = 0): boolean {
  let n = 0;
  for (let i = pos - 1; i >= min && src.charCodeAt(i) === 0x5c; i--) n++;
  return n % 2 === 1;
}

/**
 * `\(…\)` inline math, replacing @mdit/plugin-tex's rule, which rescanned to
 * the end of the paragraph for every unclosed `\(` (quadratic: 300 KB of
 * `\(` froze the tab). Same output; a failed search is remembered.
 */
export function bracketMathInline(md: MarkdownIt): void {
  let fail: { state: StateInline | null; from: number; to: number } = { state: null, from: 0, to: -1 };
  md.inline.ruler.at("math_inline_bracket", (state: StateInline, silent: boolean) => {
    const src = state.src;
    const start = state.pos;
    const max = state.posMax;
    if (silent || start + 1 >= max || src.charCodeAt(start) !== 0x5c || src.charCodeAt(start + 1) !== 0x28) return false;
    if (escapedAt(src, start)) return false;
    // closers do not depend on the opener, so a failed search stays failed
    if (fail.state === state && start >= fail.from && fail.to >= max) return false;
    let end = -1;
    for (let j = src.indexOf("\\)", start + 2); j >= 0 && j + 1 < max; j = src.indexOf("\\)", j + 1)) {
      if (!escapedAt(src, j, start + 2)) {
        end = j;
        break;
      }
    }
    if (end < 0) {
      fail = { state, from: start, to: max };
      return false;
    }
    const tok = state.push("math_inline", "math", 0);
    tok.markup = "\\(";
    tok.content = src.slice(start + 2, end);
    state.pos = end + 2;
    return true;
  });
}

// ----------------------------------------------------------- inline attrs ---

/** Attrs applied at one spot before the rest stays text: `{.a}{.b}…` is rare, and each step copies the text */
const MAX_ATTRS_AT_ONE_SPOT = 64;

/**
 * End of a `{…}` attrs block at the start of `s` (index of its `}`), or -1.
 * The same test as @mdit/plugin-attrs' "start" delimiter check: a `}` inside a
 * quoted value doesn't close it, `}}` isn't a close, `{.}` and `{#}` are empty
 */
function attrsEnd(s: string): number {
  if (s.charCodeAt(0) !== 0x7b || s.length < 3) return -1;
  let end = s.indexOf("}", 2);
  if (end < 0) return -1;
  const quote = s.indexOf('"', 2);
  if (quote >= 0 && quote < end) {
    end = -1;
    let inside = false;
    for (let i = 2; i < s.length; i++) {
      if (s.charCodeAt(i) === 0x22 && !escapedAt(s, i)) inside = !inside;
      else if (!inside && s.charCodeAt(i) === 0x7d) {
        end = i;
        break;
      }
    }
    if (end < 0) return -1;
  }
  if (s.charCodeAt(end + 1) === 0x7d) return -1;
  const first = s.charCodeAt(1);
  return (first === 0x2e || first === 0x23 ? end - 1 >= 2 : end - 1 >= 1) ? end : -1;
}

/**
 * `*a*{.c}`, `` `x`{#id} ``, `![](p){width=50}`, `[a](u){.c}`: attrs right after
 * an inline element. Replaces the plugin's inline rule, which rescanned a
 * paragraph's children from the start after every match (quadratic: 200 KB of
 * `*a*{.c} ` froze the tab for minutes). One pass; the opening token of each
 * closing one is the nearest earlier opener of that type and level, as the
 * plugin finds it, kept in a map as the pass goes. Runs before the plugin's
 * own rules so block-end attrs see the same tokens as before.
 */
export function inlineAttrs(md: MarkdownIt): void {
  const rule = (state: StateCore) => {
    for (const tok of state.tokens) {
      const ch = tok.children;
      if (tok.type !== "inline" || !ch || ch.length < 2) continue;
      const lastOpen = new Map<string, Token>();
      let out: Token[] | null = null;
      // the token before, among those kept: a used-up text is no longer there
      let prev: Token | null = null;
      for (let k = 0; k < ch.length; k++) {
        const c = ch[k]!;
        if (c.nesting === 1) lastOpen.set(`${c.type}|${c.level}`, c);
        const selfClose = prev?.type === "image" || prev?.type === "code_inline";
        if (c.type === "text" && prev && (selfClose || prev.nesting === -1)) {
          const target = selfClose ? prev : lastOpen.get(`${prev.type.replace("_close", "_open")}|${prev.level}`);
          for (let n = 0; n < MAX_ATTRS_AT_ONE_SPOT; n++) {
            const end = attrsEnd(c.content);
            if (end < 0) break;
            for (const [key, value] of parseAttrs(c.content.slice(0, end + 1), { where: "only" }) ?? []) {
              if (!target) continue;
              if (key === "class" || key === "css-module") target.attrJoin(key, value);
              else target.attrSet(key, value);
            }
            c.content = c.content.slice(end + 1);
            // after an image or code span, attrs that use up the text take the token with them
            if (selfClose && !c.content) break;
          }
          if (selfClose && !c.content) {
            out ??= ch.slice(0, k);
            continue;
          }
        }
        out?.push(c);
        prev = c;
      }
      if (out) tok.children = out;
    }
  };
  if (md.core.ruler.__rules__.some((r) => r.name === "attrs")) md.core.ruler.before("attrs", "inline_attrs", rule);
  else md.core.ruler.before("linkify", "inline_attrs", rule);
}

// ------------------------------------------------------- pathological input ---

/** Columns a table shows; the browser's table layout of 50k+ columns blocked the page for minutes */
export const MAX_TABLE_COLUMNS = 1000;

/** Rows wider than MAX_TABLE_COLUMNS lose the rest, and end with a cell saying how many */
export function capTableColumns(md: MarkdownIt): void {
  md.core.ruler.after("block", "table_columns", (state: StateCore) => {
    const t = state.tokens;
    if (!t.some((x) => x.type === "tr_open")) return;
    const out: Token[] = [];
    let cells = 0;
    let dropped = 0;
    let cellTag = "td";
    let skipping = false;
    for (let i = 0; i < t.length; i++) {
      const tok = t[i]!;
      if (tok.type === "tr_open") {
        cells = 0;
        dropped = 0;
      } else if (tok.type === "th_open" || tok.type === "td_open") {
        cellTag = tok.tag;
        if (++cells > MAX_TABLE_COLUMNS) {
          dropped++;
          skipping = true;
        }
      } else if (tok.type === "tr_close" && dropped) {
        const open = new state.Token(`${cellTag}_open`, cellTag, 1);
        open.attrSet("class", "table-more");
        const text = new state.Token("inline", "", 0);
        text.content = `…${dropped.toLocaleString("en-US")} more column${dropped === 1 ? "" : "s"}`;
        text.children = [];
        const close = new state.Token(`${cellTag}_close`, cellTag, -1);
        out.push(open, text, close);
      }
      if (!skipping) out.push(tok);
      if (skipping && (tok.type === "th_close" || tok.type === "td_close")) skipping = false;
    }
    state.tokens = out;
  });
}

/**
 * Raw HTML may open this many elements before the rest shows as text:
 * DOMParser took 19 s over 57k unclosed divs. The parser's scope checks walk
 * the open elements for every tag, so even 512 cost ~1 s more than 128 on
 * that input in Chrome; real documents nest a handful deep
 */
export const MAX_HTML_DEPTH = 128;

const words = (s: string) => new Set(s.split(" "));
const VOID = words("area base basefont bgsound br col embed frame hr image img input keygen link meta param source track wbr");
// formatting elements: the parser reopens them in the next paragraph instead of closing them
const FORMATTING = words("a b big code em font i nobr s small strike strong tt u");
// phrasing elements outside the parser's "special" category: closing the
// paragraph, list item, heading or cell around them always closes them too
const PHRASING = words("span abbr bdi bdo cite data dfn kbd mark q samp sub sup time var ins del label output meter progress ruby rb rt rp rtc");
const NON_SPECIAL = new Set([...PHRASING, ...FORMATTING, "option", "optgroup"]);
const SCOPE_BOUNDARY = words("applet caption html table td th marquee object template");
const BUTTON = words("button");
const LIST = words("ol ul");
const HEADINGS = words("h1 h2 h3 h4 h5 h6");
// start tags that close an open <p> in button scope
const CLOSES_P = words(
  "address article aside blockquote center details dialog dir div dl fieldset figcaption figure footer header hgroup main menu nav ol p search section summary ul h1 h2 h3 h4 h5 h6 pre listing form hr xmp",
);
// end tags that close up to the nearest open element of their name, if it is in scope
const BLOCK_CLOSERS = words(
  "address article aside blockquote button center details dialog dir div dl fieldset figcaption figure footer header hgroup listing main menu nav ol pre search section summary ul applet marquee object",
);
// in svg/math, these start tags leave foreign content and are HTML again
const BREAKOUT = words(
  "b big blockquote body br center code dd div dl dt em embed h1 h2 h3 h4 h5 h6 head hr i img li listing menu meta nobr ol p pre ruby s small span strong strike sub sup table tt u ul var font",
);
// foreign elements whose start-tag children are HTML (annotation-xml counted in, to be safe)
const INTEGRATION = words("foreignobject desc title mi mo mn ms mtext annotation-xml");
const MATH_TEXT = words("mi mo mn ms mtext");
const RAW_TEXT = words("script style textarea title xmp iframe noembed noframes plaintext");
const TABLE_ROW = words("tr tbody thead tfoot table td th");
const MARKER = "#md";
/**
 * HTML elements that can't nest in themselves without a counted element in
 * between: a new one closes the open one (li, dd, dt, option, rows and cells)
 * or is ignored outside its table. They don't count toward MAX_HTML_TAGS, so
 * long tables and lists stay HTML. Not optgroup or the ruby tags: outside a
 * select or ruby the parser nests those freely.
 */
const SELF_LIMITING = words("tr td th tbody thead tfoot colgroup col caption li dt dd option");
// void elements that may sit in a paragraph without closing it (unlike hr)
const INLINE_VOID = words("area br embed image img input wbr");

/**
 * Raw-HTML start tags in one document before the rest shows as text: a
 * backstop that bounds the nesting even if the model below were fooled. Tags
 * that can't add nesting by themselves (voids, rows, cells, items) don't count
 */
export const MAX_HTML_TAGS = 5000;

/**
 * Follows how the browser's HTML parser would nest the document's raw HTML,
 * and shows raw HTML as escaped text once it would nest past MAX_HTML_DEPTH
 * or after MAX_HTML_TAGS start tags.
 *
 * The model may overcount, which only escapes more HTML in a pathological
 * document; it must never undercount, which lets nesting through and freezes
 * the tab. So an element leaves the model's stack only where the parsing spec
 * guarantees it is closed: a matching end tag in scope, `<p>` closing a `<p>`,
 * `<li>` closing an `<li>`, a cell or row closing the one before, phrasing
 * elements at the end of their paragraph. Anything uncertain (unknown names,
 * foreign content, misnested formatting, a markdown block a raw tag kept open)
 * stays, and markdown elements raw HTML may have kept open are counted as
 * markers. Tags are read with a small tokenizer that knows comments, quoted
 * attributes and raw-text elements, so `<!-- </div> -->` or `title="</div>"`
 * close nothing.
 */
export function capHtmlDepth(md: MarkdownIt): void {
  md.core.ruler.push("html_depth", (state: StateCore) => {
    const names: string[] = [];
    const foreign: boolean[] = [];
    let tags = 0;
    let over = false;
    // inside a comment, CDATA, bogus comment or raw-text element: what ends it
    let skip: { end: RegExp; raw: boolean } | null = null;
    // after a tag left unterminated, its end is somewhere in the markdown output: stop trusting closers
    let noPops = false;

    const depth = () => names.length;
    const push = (name: string, isForeign = false) => {
      names.push(name);
      foreign.push(isForeign);
      if (names.length > MAX_HTML_DEPTH) over = true;
    };
    const popTo = (i: number) => {
      if (noPops || i < 0) return;
      names.length = i;
      foreign.length = i;
    };
    const top = () => names.length - 1;
    const htmlAt = (i: number) => !foreign[i] && names[i] !== MARKER;
    const inForeign = () => names.length > 0 && foreign[top()]! && !INTEGRATION.has(names[top()]!);
    /** Nearest open HTML element matching `is`, if nothing between it and the top ends the scope */
    const inScope = (is: (n: string) => boolean, extra: Set<string> | null) => {
      for (let i = top(); i >= 0; i--) {
        const n = names[i]!;
        if (!htmlAt(i)) return -1;
        if (is(n)) return i;
        if (SCOPE_BOUNDARY.has(n) || extra?.has(n)) return -1;
      }
      return -1;
    };
    /** Nearest open table element of `want`, stopping at a table not wanted, template, html or anything uncertain */
    const inTable = (want: Set<string>) => {
      for (let i = top(); i >= 0; i--) {
        const n = names[i]!;
        if (!htmlAt(i) || n === "template" || n === "html") return -1;
        if (want.has(n)) return i;
        if (n === "table") return -1;
      }
      return -1;
    };
    const closeP = () => popTo(inScope((n) => n === "p", BUTTON));
    const truncate = (i: number) => {
      if (i < names.length) {
        names.length = i;
        foreign.length = i;
      }
    };
    // the inline being read: where its elements start, and whether its paragraph's end surely closes them
    let inline: { mark: number; ok: boolean } | null = null;
    // per open markdown block: where its markers are
    const blocks: number[] = [];

    const start = (name: string, selfClosing: boolean) => {
      const t = top();
      const cur = t >= 0 ? names[t]! : "";
      const childOfForeign =
        (t >= 0 && foreign[t] && !INTEGRATION.has(cur) && !BREAKOUT.has(name)) ||
        (MATH_TEXT.has(cur) && foreign[t] && (name === "mglyph" || name === "malignmark"));
      // only tags that can add nesting on their own count toward the backstop
      if (!(!childOfForeign && (VOID.has(name) || SELF_LIMITING.has(name))) && ++tags > MAX_HTML_TAGS) {
        over = true;
        return;
      }
      // inside a paragraph, anything but phrasing may end the paragraph, so its end no longer closes what follows
      if (inline && (childOfForeign || !(PHRASING.has(name) || FORMATTING.has(name) || INLINE_VOID.has(name)))) inline.ok = false;
      if (name === "html" || name === "head" || name === "body") return;
      if (childOfForeign || name === "svg" || name === "math") {
        // `/>` closes an element only in foreign content (and svg/math themselves)
        if (!selfClosing) push(name, true);
        return;
      }
      if (name === "li" || name === "dd" || name === "dt") {
        // closes the nearest item of its kind, walking past only elements the parser walks past
        const same = name === "li" ? (n: string) => n === "li" : (n: string) => n === "dd" || n === "dt";
        for (let i = top(); i >= 0; i--) {
          const n = names[i]!;
          if (!htmlAt(i)) break;
          if (same(n)) {
            popTo(i);
            break;
          }
          if (!NON_SPECIAL.has(n) && n !== "address" && n !== "div" && n !== "p") break;
        }
      }
      if (CLOSES_P.has(name) || name === "li" || name === "dd" || name === "dt") closeP();
      if (HEADINGS.has(name) && t >= 0 && htmlAt(top()) && HEADINGS.has(names[top()]!)) popTo(top());
      if (name === "td" || name === "th" || name === "tr" || name === "tbody" || name === "thead" || name === "tfoot") {
        // close the cell, row or section before, then add the ones the parser implies
        const closes = name === "td" || name === "th" ? words("td th") : name === "tr" ? words("td th tr") : words("td th tr tbody thead tfoot");
        for (
          let i = inTable(new Set([...closes, "table", ...TABLE_ROW]));
          i >= 0 && closes.has(names[i]!);
          i = inTable(new Set([...closes, "table", ...TABLE_ROW]))
        )
          popTo(i);
        const ctx = inTable(TABLE_ROW);
        const around = ctx >= 0 ? names[ctx]! : "";
        const cell = name === "td" || name === "th";
        if (cell && around === "table") {
          push("tbody");
          push("tr");
        } else if (cell && (around === "tbody" || around === "thead" || around === "tfoot")) push("tr");
        else if (name === "tr" && around === "table") push("tbody");
      }
      if (name === "option" || name === "optgroup") if (t >= 0 && htmlAt(top()) && names[top()] === "option") popTo(top());
      if (name === "rb" || name === "rtc" || name === "rt" || name === "rp") {
        if (inScope((n) => n === "ruby", null) >= 0) {
          const implied = name === "rb" || name === "rtc" ? words("rb rp rt rtc") : words("rb rp rt");
          while (names.length && htmlAt(top()) && implied.has(names[top()]!)) popTo(top());
        }
      }
      if (VOID.has(name)) return;
      push(name);
      if (RAW_TEXT.has(name)) skip = { end: new RegExp(name === "plaintext" ? "$^" : `</${name}(?=[\\s/>])`, "gi"), raw: true };
    };

    const end = (name: string) => {
      if (noPops || name === "html" || name === "head" || name === "body" || name === "br" || name === "form") return;
      const t = top();
      if (t < 0) return;
      if (foreign[t]) {
        // foreign end tags close the nearest foreign element of the name, if all above it are foreign
        for (let i = t; i >= 0 && foreign[i]; i--)
          if (names[i] === name) {
            popTo(i);
            return;
          }
        return;
      }
      if (FORMATTING.has(name)) {
        // misnested formatting goes through the adoption agency: only a formatting element on top surely closes
        if (htmlAt(t) && names[t] === name) popTo(t);
        return;
      }
      if (name === "p") return popTo(inScope((n) => n === "p", BUTTON));
      if (name === "li") return popTo(inScope((n) => n === "li", LIST));
      if (name === "dd" || name === "dt") return popTo(inScope((n) => n === name, null));
      if (HEADINGS.has(name)) return popTo(inScope((n) => HEADINGS.has(n), null));
      if (BLOCK_CLOSERS.has(name)) return popTo(inScope((n) => n === name, null));
      if (name === "table") return popTo(inTable(words("table")));
      if (TABLE_ROW.has(name) || name === "caption") return popTo(inTable(new Set([name])));
      if (name === "colgroup" || name === "option") return void (htmlAt(t) && names[t] === name && popTo(t));
      if (name === "optgroup") {
        if (htmlAt(t) && names[t] === "option" && t > 0 && htmlAt(t - 1) && names[t - 1] === "optgroup") popTo(t - 1);
        else if (htmlAt(t) && names[t] === "optgroup") popTo(t);
        return;
      }
      if (name === "select") {
        for (let i = t; i >= 0 && htmlAt(i); i--) {
          if (names[i] === "select") return popTo(i);
          if (names[i] !== "option" && names[i] !== "optgroup") return;
        }
        return;
      }
      if (name === "template") {
        for (let i = t; i >= 0 && htmlAt(i); i--) if (names[i] === "template") return popTo(i);
        return;
      }
      // any other end tag: walk down past elements the parser walks past
      for (let i = t; i >= 0; i--) {
        const n = names[i]!;
        if (!htmlAt(i)) return;
        if (n === name) return popTo(i);
        if (!NON_SPECIAL.has(n)) return;
      }
    };

    /** Feeds one raw-HTML token's tags to the model; true once the limits are passed */
    const visit = (s: string) => {
      let i = 0;
      while (i < s.length && !over) {
        if (skip) {
          skip.end.lastIndex = i;
          const m = skip.end.exec(s);
          if (!m) return over;
          // a raw-text element ends at its end tag, which is then read as one
          i = skip.raw ? m.index : m.index + m[0].length;
          skip = null;
          continue;
        }
        const lt = s.indexOf("<", i);
        if (lt < 0) break;
        const c = s.charCodeAt(lt + 1);
        if (c === 0x21) {
          if (s.startsWith("<!--", lt)) {
            if (s.startsWith(">", lt + 4)) i = lt + 5;
            else if (s.startsWith("->", lt + 4)) i = lt + 6;
            else ((skip = { end: /--!?>/g, raw: false }), (i = lt + 4));
          } else if (inForeign() && s.startsWith("<![CDATA[", lt)) ((skip = { end: /\]\]>/g, raw: false }), (i = lt + 9));
          else ((skip = { end: />/g, raw: false }), (i = lt + 2));
          continue;
        }
        if (c === 0x3f) {
          skip = { end: />/g, raw: false };
          i = lt + 2;
          continue;
        }
        const closing = c === 0x2f;
        const at = closing ? lt + 2 : lt + 1;
        if (!/[a-zA-Z]/.test(s[at] ?? "")) {
          if (!closing) i = lt + 1;
          else if (s[at] === ">") i = at + 1;
          else ((skip = { end: />/g, raw: false }), (i = at));
          continue;
        }
        let j = at;
        while (j < s.length && !/[\s/>]/.test(s[j]!)) j++;
        const name = s.slice(at, j).toLowerCase();
        let selfClosing = false;
        let close = -1;
        while (j < s.length) {
          const ch = s[j]!;
          if (ch === ">") {
            close = j;
            break;
          }
          if (ch === "/") {
            selfClosing = s[j + 1] === ">";
            j++;
            continue;
          }
          if (/\s/.test(ch)) {
            j++;
            continue;
          }
          selfClosing = false;
          j++; // an attribute name, whose first character may be anything, `=` included
          while (j < s.length && !/[\s/>=]/.test(s[j]!)) j++;
          let k = j;
          while (k < s.length && /\s/.test(s[k]!)) k++;
          if (s[k] !== "=") {
            j = k;
            continue;
          }
          k++;
          while (k < s.length && /\s/.test(s[k]!)) k++;
          const q = s[k];
          if (q === '"' || q === "'") {
            const e = s.indexOf(q, k + 1);
            j = e < 0 ? s.length : e + 1;
          } else {
            while (k < s.length && !/[\s>]/.test(s[k]!)) k++;
            j = k;
          }
        }
        if (close < 0) {
          // the tag runs on into what follows: a start tag still opens, and closers can't be trusted any more
          if (!closing) start(name, false);
          noPops = true;
          break;
        }
        if (closing) {
          const before = depth();
          end(name);
          // an end tag that closed nothing of this inline's own (`</p>`, `</span>` of an outer span) may have ended the paragraph
          if (inline && (depth() === before || depth() < inline.mark)) inline.ok = false;
        } else start(name, selfClosing);
        i = close + 1;
      }
      return over;
    };

    /**
     * Whether the element around the inline at i closes right after it: a
     * paragraph, heading, cell or term. Not a tight list item followed by a
     * nested list, or a callout title, where what the inline opened stays open.
     */
    const closesAfter = (i: number) => {
      const prev = state.tokens[i - 1];
      if (!prev) return false;
      if (prev.type === "paragraph_open") return !prev.hidden || state.tokens[i + 2]?.type === "list_item_close";
      return prev.type === "heading_open" || prev.type === "th_open" || prev.type === "td_open" || prev.type === "dt_open";
    };

    state.tokens.forEach((tok, idx) => {
      if (tok.type === "html_block") {
        if (over || visit(tok.content)) tok.type = "html_block_text";
      } else if (tok.type === "inline" && tok.children) {
        inline = { mark: depth(), ok: true };
        for (const c of tok.children) {
          if (c.type === "html_inline") {
            if (over || visit(c.content)) c.type = "text";
          } else if (c.type !== "text" && c.type !== "softbreak" && inForeign()) {
            // markdown's own tag leaves svg/math, or may
            push(MARKER);
            inline.ok = false;
          }
        }
        const { mark, ok } = inline;
        inline = null;
        if (over || !ok || !closesAfter(idx)) return;
        // only phrasing opened, nothing closed beyond it: the paragraph's end closes it all,
        // apart from formatting elements, which the parser carries on
        const kept = names.slice(mark).filter((n) => FORMATTING.has(n));
        truncate(mark);
        for (const n of kept) push(n);
      } else if (tok.nesting === 1) {
        // markdown's own elements, two per block (callouts and tables render a wrapper too):
        // raw end tags stop at them as the parser does, and raw HTML may keep them open
        blocks.push(depth());
        push(MARKER);
        push(MARKER);
      } else if (tok.nesting === -1) {
        const at = blocks.pop();
        // closed only if nothing raw is left inside; otherwise the parser may ignore the end tag
        if (at !== undefined && depth() === at + 2 && names[at] === MARKER && names[at + 1] === MARKER) truncate(at);
      } else if (!over && inForeign()) push(MARKER);
    });
  });
  md.renderer.rules.html_block_text = (tokens: Token[], idx: number) => `<p>${escapeHtml(tokens[idx]!.content.trimEnd())}</p>\n`;
}
