// markdown-it plugins written for mdview: callouts (GitHub alerts and Obsidian
// callouts), MkDocs admonitions, Pandoc/Docusaurus fenced divs, wiki links and
// embeds, Obsidian comments and tags, heading ids, source line numbers.
import type { MarkdownIt, Token, StateCore, StateBlock, StateInline, RendererRule } from "markdown-it";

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
export function calloutOpen(md: MarkdownIt, m: CalloutMeta, attrs = ""): string {
  const type = m.callout;
  const title = m.title ? md.renderInline(m.title) : escapeHtml(titleCase(m.label));
  const head = `<span class="callout-icon" aria-hidden="true"></span><span class="callout-label">${title}</span>`;
  if (m.fold) {
    return `<details class="callout callout-${type}" data-callout="${type}"${m.fold === "+" ? " open" : ""}${attrs}><summary class="callout-title">${head}</summary><div class="callout-body">\n`;
  }
  return `<div class="callout callout-${type}" data-callout="${type}"${attrs}><div class="callout-title">${head}</div><div class="callout-body">\n`;
}

export function calloutClose(m: CalloutMeta): string {
  return m.fold ? "</div></details>\n" : "</div></div>\n";
}

const CALLOUT_RE = /^\[!([\w-]+)\]([+-]?)(?:[ \t]+(.*))?$/;

/** `> [!NOTE]` (GitHub) and `> [!tip]- Custom title` (Obsidian, foldable) */
export function callouts(md: MarkdownIt): void {
  md.core.ruler.before("inline", "callouts", (state: StateCore) => {
    const t = state.tokens;
    for (let i = 0; i < t.length; i++) {
      if (t[i]!.type !== "blockquote_open") continue;
      const p = t[i + 1];
      const inline = t[i + 2];
      if (p?.type !== "paragraph_open" || inline?.type !== "inline") continue;
      const nl = inline.content.indexOf("\n");
      const first = nl >= 0 ? inline.content.slice(0, nl) : inline.content;
      const m = CALLOUT_RE.exec(first.trim());
      if (!m) continue;
      const meta: CalloutMeta = { callout: calloutType(m[1]!), label: m[1]!, title: (m[3] ?? "").trim(), fold: m[2] as CalloutMeta["fold"] };
      t[i]!.meta = meta;
      // matching close: first blockquote_close at the same nesting level
      for (let j = i + 1; j < t.length; j++) {
        if (t[j]!.type === "blockquote_close" && t[j]!.level === t[i]!.level) {
          t[j]!.meta = meta;
          break;
        }
      }
      const rest = nl >= 0 ? inline.content.slice(nl + 1) : "";
      if (rest.trim()) inline.content = rest;
      else t.splice(i + 1, 3); // the paragraph held only the marker
    }
  });
  const open = md.renderer.rules.blockquote_open;
  const close = md.renderer.rules.blockquote_close;
  md.renderer.rules.blockquote_open = (tokens: Token[], idx: number, opts, env, self) => {
    const m = tokens[idx]!.meta as CalloutMeta | null;
    if (m?.callout) return calloutOpen(md, m, lineAttr(tokens[idx]!));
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
  md.renderer.rules.admonition_open = (tokens: Token[], idx: number) => {
    const m = tokens[idx]!.meta as unknown as CalloutMeta & { noTitle: boolean };
    const html = calloutOpen(md, m, lineAttr(tokens[idx]!));
    return m.noTitle && !m.fold ? html.replace(/<div class="callout-title">[\s\S]*?<\/div>/, "") : html;
  };
  md.renderer.rules.admonition_close = (tokens: Token[], idx: number) => calloutClose(tokens[idx]!.meta as unknown as CalloutMeta);
}

// ------------------------------------------------------------ fenced divs ---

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
      const om = /^(:{3,})\s*(.*?)\s*:*\s*$/.exec(line);
      if (!om || !om[2]) return false; // an opening fence needs a class or type
      if (silent) return true;
      const fenceLen = om[1]!.length;
      // find the matching closing fence, counting nested fenced divs
      let depth = 1;
      let next = startLine + 1;
      for (; next < endLine; next++) {
        const p = state.bMarks[next]! + state.tShift[next]!;
        if (state.sCount[next]! < state.blkIndent) break;
        const l = state.src.slice(p, state.eMarks[next]);
        const m = /^(:{3,})\s*(.*?)\s*$/.exec(l);
        if (!m) continue;
        if (m[2] && !/^:*$/.test(m[2])) depth++;
        else if (m[1]!.length >= 3) {
          depth--;
          if (depth === 0 && m[1]!.length >= Math.min(fenceLen, 3)) break;
        }
      }
      const params = om[2]!;
      const open = state.push("fenced_div_open", "div", 1);
      open.info = params;
      open.map = [startLine, next];
      open.block = true;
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
  const parse = (params: string) => {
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
  };
  md.renderer.rules.fenced_div_open = (tokens: Token[], idx: number) => {
    const p = parse(tokens[idx]!.info);
    const idAttr = p.id ? ` id="${escapeHtml(p.id)}"` : "";
    if (p.type) {
      const meta: CalloutMeta = { callout: calloutType(p.type), label: p.type, title: p.title, fold: "" };
      return calloutOpen(md, meta, idAttr + lineAttr(tokens[idx]!));
    }
    const cls = p.classes.map(escapeHtml).join(" ");
    return `<div class="fenced-div ${cls}"${idAttr}${lineAttr(tokens[idx]!)}>\n`;
  };
  md.renderer.rules.fenced_div_close = (tokens: Token[], idx: number) => {
    const p = parse(tokens[idx]!.info);
    return p.type ? "</div></div>\n" : "</div>\n";
  };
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
    const end = src.indexOf("]]", pos + 2);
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
    const { target, alias, embed } = tokens[idx]!.meta as { target: string; alias: string; embed: boolean };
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
    const label = alias || target.replace(/#\^?/, " › ");
    return `<a class="wikilink" data-wikilink="${t}" href="#">${escapeHtml(label)}</a>`;
  };
}

// --------------------------------------------------------------- comments ---

/** Obsidian `%% hidden %%` comments, inline or spanning lines; fenced code is left alone */
export function stripObsidianComments(src: string): string {
  if (!src.includes("%%")) return src;
  const lines = src.split("\n");
  let fence: string | null = null;
  let inComment = false;
  const out: string[] = [];
  for (const line of lines) {
    const fm = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (!inComment && fm) {
      if (!fence) fence = fm[1]!;
      else if (line.trim().startsWith(fence)) fence = null;
      out.push(line);
      continue;
    }
    if (fence) {
      out.push(line);
      continue;
    }
    let rest = line;
    let kept = "";
    while (rest.length) {
      const i = rest.indexOf("%%");
      if (i < 0) {
        if (!inComment) kept += rest;
        break;
      }
      if (!inComment) kept += rest.slice(0, i);
      inComment = !inComment;
      rest = rest.slice(i + 2);
    }
    // keep blank lines so line numbers stay aligned with the source
    out.push(kept);
  }
  return out.join("\n");
}

// ------------------------------------------------------------------- tags ---

/** Obsidian `#tag` and `#nested/tag` (not headings, not `#123`) */
export function hashtags(md: MarkdownIt): void {
  md.inline.ruler.push("hashtag", (state: StateInline, silent: boolean) => {
    const pos = state.pos;
    if (state.src.charCodeAt(pos) !== 0x23) return false;
    const prev = pos > 0 ? state.src[pos - 1]! : " ";
    if (!/[\s([]/.test(prev)) return false;
    const m = /^#([\p{L}\p{N}_\-/]+)/u.exec(state.src.slice(pos));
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
      .replace(/<[^>]*>/g, "")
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
