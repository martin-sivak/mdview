// How deep the browser would nest a rendered document, so raw HTML that would
// nest without bound (and freeze the tab in the browser's parser) shows as
// text instead. The renderer feeds this the whole output in order, its own
// markup and the document's raw HTML alike, and a small model of the HTML
// tree builder follows the stack of open elements.
import type { MarkdownIt, Token } from "markdown-it";

/** Raw-HTML elements (and markdown elements raw HTML kept open) that may be open at once before the rest shows as text */
export const MAX_HTML_DEPTH = 128;

/**
 * Raw-HTML start tags in one document, still open at the end of the run of raw
 * HTML they were opened in, before the rest shows as text: a backstop on top
 * of the model. Tags that can't add nesting by themselves (voids, rows, cells,
 * items) don't count
 */
export const MAX_HTML_TAGS = 5000;

/**
 * Formatting elements the parser may reopen ("reconstruct") across the whole
 * document before raw HTML shows as text. Each reopened element is a real
 * element in the page: a hundred left open before a few thousand paragraphs
 * multiply into millions without the nesting growing at all
 */
export const MAX_HTML_REBUILT = 10000;

const words = (s: string) => new Set(s.split(" "));
const VOID = words("area base basefont bgsound br col embed frame hr image img input keygen link meta param source track wbr");
const FORMATTING = words("a b big code em font i nobr s small strike strong tt u");
// the spec's "special" category; everything else (unknown names included) the parser walks past
const SPECIAL = words(
  "address applet area article aside base basefont bgsound blockquote body br button caption center col colgroup dd details dir div dl dt embed fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hgroup hr html iframe img input keygen li link listing main marquee menu meta nav noembed noframes noscript object ol p param plaintext pre script search section select source style summary table tbody td template textarea tfoot th thead title tr track ul wbr xmp",
);
const FOREIGN_SPECIAL = words("mi mo mn ms mtext annotation-xml foreignobject desc title");
const SCOPE = words("applet caption html table td th marquee object template");
const HEADINGS = words("h1 h2 h3 h4 h5 h6");
const IMPLIED_END = words("dd dt li optgroup option p rb rp rt rtc");
// start tags that close an open <p> in button scope (not table: DOMParser documents are in quirks mode)
const CLOSES_P = words(
  "address article aside blockquote center details dialog dir div dl fieldset figcaption figure footer header hgroup main menu nav ol p search section summary ul h1 h2 h3 h4 h5 h6 pre listing form hr xmp plaintext li dd dt",
);
const BLOCK_END = words(
  "address article aside blockquote button center details dialog dir div dl fieldset figcaption figure footer header hgroup listing main menu nav ol pre search section summary ul",
);
// start tags (in body) that reopen the formatting elements a block closed
const RECONSTRUCTS = words(
  "a b big code em font i nobr s small strike strong tt u applet marquee object area br embed img keygen wbr input image select math svg xmp",
);
const NO_RECONSTRUCT = new Set([
  ...CLOSES_P,
  ...words(
    "table caption col colgroup tbody td tfoot th thead tr html head body frameset template textarea iframe noembed plaintext hr param source track base basefont bgsound link meta script style title",
  ),
]);
// in svg/math, these start tags leave foreign content
const BREAKOUT = words(
  "b big blockquote body br center code dd div dl dt em embed h1 h2 h3 h4 h5 h6 head hr i img li listing menu meta nobr ol p pre ruby s small span strong strike sub sup table tt u ul var",
);
const MATH_TEXT = words("mi mo mn ms mtext");
// foreign elements whose children are HTML (annotation-xml counted in whatever its encoding: when in doubt, HTML)
const HTML_POINT = words("foreignobject desc title annotation-xml");
const RAW_TEXT = words("script style textarea title xmp iframe noembed noframes plaintext");
// elements that put a marker in the list of active formatting elements
const AFE_MARKER = words("td th caption applet marquee object template");
// can't nest in themselves without a counted element in between, so they don't count toward the backstop
// (not optgroup or the ruby tags: outside a select or ruby the parser nests those freely)
const SELF_LIMITING = words("tr td th tbody thead tfoot colgroup col caption li dt dd option");

interface El {
  name: string;
  foreign: boolean;
  /** a markdown element whose block is still open in the token stream: bounded by markdown's own nesting, not counted */
  free: boolean;
  open: boolean;
  /** the raw-HTML run that opened it, 0 for markdown and the parser's own */
  run: number;
  /** for the list of active formatting elements: tag name and attributes, as Noah's Ark compares them */
  key?: string;
  /** opened by markdown's own markup (free or since released), not by raw HTML or the parser */
  md?: boolean;
}

interface Tag {
  name: string;
  closing: boolean;
  selfClosing: boolean;
  attrs: string;
  attrNames: string[];
}

const enum S {
  Data,
  TagOpen,
  EndTagOpen,
  TagName,
  BeforeAttr,
  AttrName,
  AfterAttrName,
  BeforeValue,
  ValueDq,
  ValueSq,
  ValueUnq,
  AfterValue,
  SelfClosing,
  Markup,
  Comment,
  Bogus,
  Cdata,
  RawText,
}

const isSpace = (c: string) => c === " " || c === "\t" || c === "\n" || c === "\f" || c === "\r";
const isAlpha = (c: string) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z");

/**
 * The HTML tokenizer's states that matter for finding tags: comments, bogus
 * comments, CDATA, quoted attribute values and raw-text elements, across
 * chunk boundaries. `<!-- </div> -->` and `title="</div>"` close nothing.
 */
class Tokenizer {
  private s = S.Data;
  private tag: Tag = { name: "", closing: false, selfClosing: false, attrs: "", attrNames: [] };
  private attr = "";
  private tagRaw = false;
  private markup = "";
  private tail = "";
  private rawName = "";
  constructor(
    private onTag: (t: Tag, raw: boolean) => void,
    private onText: (text: string) => void,
    private inForeign: () => boolean,
  ) {}

  save() {
    const { s, attr, tagRaw, markup, tail, rawName } = this;
    return { s, attr, tagRaw, markup, tail, rawName, tag: { ...this.tag, attrNames: [...this.tag.attrNames] } };
  }
  load(saved: ReturnType<Tokenizer["save"]>): void {
    Object.assign(this, saved);
  }

  feed(src: string, raw: boolean): void {
    let i = 0;
    const n = src.length;
    const begin = (closing: boolean) => {
      this.tag = { name: "", closing, selfClosing: false, attrs: "", attrNames: [] };
    };
    const emit = () => {
      if (this.attr) this.tag.attrNames.push(this.attr.toLowerCase());
      this.attr = "";
      this.s = S.Data;
      const t = this.tag;
      if (!t.closing && RAW_TEXT.has(t.name) && !this.inForeign()) {
        this.onTag(t, this.tagRaw);
        this.s = S.RawText;
        this.rawName = t.name;
        this.tail = "";
        return;
      }
      this.onTag(t, this.tagRaw);
    };
    while (i < n) {
      const c = src[i]!;
      switch (this.s) {
        case S.Data: {
          const lt = src.indexOf("<", i);
          const end = lt < 0 ? n : lt;
          if (end > i) this.onText(src.slice(i, end));
          if (lt < 0) return;
          i = lt + 1;
          this.s = S.TagOpen;
          this.tagRaw = raw;
          break;
        }
        case S.TagOpen:
          if (c === "!") {
            this.s = S.Markup;
            this.markup = "";
            i++;
          } else if (c === "/") {
            this.s = S.EndTagOpen;
            i++;
          } else if (isAlpha(c)) {
            begin(false);
            this.s = S.TagName;
          } else if (c === "?") {
            this.s = S.Bogus;
            i++;
          } else {
            this.onText("<");
            this.s = S.Data;
          }
          break;
        case S.EndTagOpen:
          if (isAlpha(c)) {
            begin(true);
            this.s = S.TagName;
          } else if (c === ">") {
            this.s = S.Data;
            i++;
          } else this.s = S.Bogus;
          break;
        case S.TagName:
          if (isSpace(c)) this.s = S.BeforeAttr;
          else if (c === "/") this.s = S.SelfClosing;
          else if (c === ">") emit();
          else this.tag.name += c.toLowerCase();
          i++;
          break;
        case S.BeforeAttr:
          if (isSpace(c)) i++;
          else if (c === "/") {
            this.s = S.SelfClosing;
            i++;
          } else if (c === ">") {
            emit();
            i++;
          } else {
            // an attribute name's first character may be anything, `=` included
            this.attr = c;
            this.tag.attrs += c;
            this.s = S.AttrName;
            i++;
          }
          break;
        case S.AttrName:
          if (isSpace(c)) this.s = S.AfterAttrName;
          else if (c === "/" || c === ">") {
            this.tag.attrNames.push(this.attr.toLowerCase());
            this.attr = "";
            this.s = S.BeforeAttr;
            break;
          } else if (c === "=") {
            this.tag.attrNames.push(this.attr.toLowerCase());
            this.attr = "";
            this.s = S.BeforeValue;
          } else this.attr += c;
          this.tag.attrs += c;
          i++;
          break;
        case S.AfterAttrName:
          if (isSpace(c)) i++;
          else if (c === "=") {
            this.tag.attrNames.push(this.attr.toLowerCase());
            this.attr = "";
            this.s = S.BeforeValue;
            this.tag.attrs += c;
            i++;
          } else {
            this.tag.attrNames.push(this.attr.toLowerCase());
            this.attr = "";
            this.s = S.BeforeAttr;
          }
          break;
        case S.BeforeValue:
          if (isSpace(c)) i++;
          else if (c === '"' || c === "'") {
            this.s = c === '"' ? S.ValueDq : S.ValueSq;
            this.tag.attrs += c;
            i++;
          } else if (c === ">") {
            this.s = S.BeforeAttr;
          } else this.s = S.ValueUnq;
          break;
        case S.ValueDq:
        case S.ValueSq: {
          const q = this.s === S.ValueDq ? '"' : "'";
          const e = src.indexOf(q, i);
          if (e < 0) {
            this.tag.attrs += src.slice(i);
            return;
          }
          this.tag.attrs += src.slice(i, e + 1);
          i = e + 1;
          this.s = S.AfterValue;
          break;
        }
        case S.ValueUnq:
          if (isSpace(c)) this.s = S.BeforeAttr;
          else if (c === ">") {
            this.s = S.BeforeAttr;
            break;
          } else this.tag.attrs += c;
          i++;
          break;
        case S.AfterValue:
          if (c === "/") {
            this.s = S.SelfClosing;
            i++;
          } else this.s = S.BeforeAttr;
          if (isSpace(c)) i++;
          break;
        case S.SelfClosing:
          if (c === ">") {
            this.tag.selfClosing = true;
            emit();
            i++;
          } else this.s = S.BeforeAttr;
          break;
        case S.Markup: {
          // "<!" seen: a comment, CDATA in foreign content, or a bogus comment
          this.markup += c;
          i++;
          const m = this.markup;
          if ("--".startsWith(m) && m.length < 2) break;
          if (m === "--") {
            this.s = S.Comment;
            this.tail = "";
            // `<!-->` and `<!--->` end at once
            if (src[i] === ">") {
              this.s = S.Data;
              i++;
            } else if (src.startsWith("->", i)) {
              this.s = S.Data;
              i += 2;
            }
            break;
          }
          if (this.inForeign() && "[CDATA[".startsWith(m)) {
            if (m === "[CDATA[") {
              this.s = S.Cdata;
              this.tail = "";
            }
            break;
          }
          this.s = S.Bogus;
          if (m.endsWith(">")) this.s = S.Data;
          break;
        }
        case S.Comment:
        case S.Cdata: {
          const text = this.tail + src.slice(i);
          const m = this.s === S.Comment ? /--!?>/.exec(text) : /\]\]>/.exec(text);
          if (!m) {
            this.tail = text.slice(-3);
            return;
          }
          i += m.index + m[0].length - this.tail.length;
          this.tail = "";
          this.s = S.Data;
          break;
        }
        case S.Bogus: {
          const e = src.indexOf(">", i);
          if (e < 0) return;
          i = e + 1;
          this.s = S.Data;
          break;
        }
        case S.RawText: {
          if (this.rawName === "plaintext") return;
          const text = this.tail + src.slice(i);
          const re = new RegExp(`</${this.rawName}(?=[\\s/>])`, "i");
          const m = re.exec(text);
          if (!m) {
            this.tail = text.slice(-(this.rawName.length + 2));
            return;
          }
          // the end tag is read as one
          i += m.index - this.tail.length;
          this.tail = "";
          this.s = S.Data;
          if (i < 0) {
            // it began in the previous chunk: read it from what was carried over
            const carried = text.slice(m.index, m.index - i);
            i = 0;
            this.feed(carried, raw);
          }
          break;
        }
      }
    }
  }
}

/**
 * The tree builder's stack of open elements, with the parts that decide what
 * stays open: scopes, implied end tags, table insertion modes, foreign
 * content and its breakouts, the list of active formatting elements and its
 * reconstruction, and the adoption agency. Where the spec's outcome isn't
 * certain from the stack alone, the model keeps the element (overcounts):
 * that only escapes more HTML in a pathological document, while undercounting
 * would let nesting through.
 */
class TreeModel {
  readonly stack: El[] = [];
  private afe: (El | null)[] = [];
  counted = 0;
  tags = 0;
  /** open elements markdown didn't open: raw HTML's, the parser's own, reopened ones */
  private others = 0;
  /** elements reopened from the formatting list so far, toward MAX_HTML_REBUILT */
  private rebuilt = 0;
  over = false;
  /** reading one raw-HTML token, which is shown as text instead if it trips a limit */
  inRaw = false;
  /** a limit tripped inside the raw token being read: stop reading it (it may be huge), it's rolled back */
  private aborted = false;
  /** the markdown block whose output is being read, for its elements; null for raw HTML and the parser's own */
  owner: El[] | null = null;
  run = 0;
  /** start tags of the current run still open, toward the backstop */
  private pending = 0;
  private reconstructing = false;
  readonly tokenizer: Tokenizer;

  constructor() {
    this.tokenizer = new Tokenizer(
      (t, raw) => this.tag(t, raw),
      (text) => this.text(text),
      () => this.inForeign(),
    );
  }

  // ------------------------------------------------------------------ stack
  private top(): El | undefined {
    return this.stack[this.stack.length - 1];
  }
  private push(name: string, foreign = false, raw = false): El {
    const free = !!this.owner && !this.reconstructing;
    const el: El = { name, foreign, free, open: true, run: raw ? this.run : 0, md: free };
    if (!free) this.others++;
    this.stack.push(el);
    if (raw && (foreign || !SELF_LIMITING.has(name)) && ++this.pending + this.tags > MAX_HTML_TAGS) this.trip();
    if (free) this.owner!.push(el);
    else this.counted++;
    if (this.counted > MAX_HTML_DEPTH) this.trip();
    return el;
  }
  private trip(): void {
    this.over = true;
    if (this.inRaw) this.aborted = true;
  }
  private removeAt(i: number): void {
    const [el] = this.stack.splice(i, 1);
    if (!el) return;
    el.open = false;
    if (!el.free) this.counted--;
    if (!el.md) this.others--;
    if (el.run === this.run && el.run && (el.foreign || !SELF_LIMITING.has(el.name))) this.pending--;
    if (!el.foreign && AFE_MARKER.has(el.name)) this.clearAfeToMarker();
  }
  private popTo(i: number): void {
    if (i < 0) return;
    while (this.stack.length > i) this.removeAt(this.stack.length - 1);
  }
  private popUntil(is: (el: El) => boolean): void {
    for (let i = this.stack.length - 1; i >= 0; i--) if (is(this.stack[i]!)) return this.popTo(i);
  }
  /** A markdown block closed in the token stream: what of it is still open now counts */
  release(els: El[]): void {
    for (const el of els)
      if (el.open && el.free) {
        el.free = false;
        this.counted++;
      }
    if (this.counted > MAX_HTML_DEPTH) this.trip();
  }

  private isHtml = (el: El, name: string) => !el.foreign && el.name === name;
  private special = (el: El) => (el.foreign ? FOREIGN_SPECIAL.has(el.name) : SPECIAL.has(el.name));
  private boundary(el: El, kind: "default" | "list" | "button" | "table" | "select"): boolean {
    if (kind === "table") return !el.foreign && (el.name === "html" || el.name === "table" || el.name === "template");
    if (kind === "select") return !(!el.foreign && (el.name === "optgroup" || el.name === "option"));
    if (el.foreign) return FOREIGN_SPECIAL.has(el.name);
    if (SCOPE.has(el.name)) return true;
    return (kind === "list" && (el.name === "ol" || el.name === "ul")) || (kind === "button" && el.name === "button");
  }
  /** Index of the nearest open HTML element matching `is` in the given scope, or -1 */
  private inScope(is: (n: string) => boolean, kind: "default" | "list" | "button" | "table" | "select" = "default"): number {
    for (let i = this.stack.length - 1; i >= 0; i--) {
      const el = this.stack[i]!;
      if (!el.foreign && is(el.name)) return i;
      if (this.boundary(el, kind)) return -1;
    }
    return -1;
  }
  private closeP(): void {
    const i = this.inScope((n) => n === "p", "button");
    if (i >= 0) this.popTo(i);
  }
  private generateImplied(except?: string): void {
    for (let t = this.top(); t && !t.foreign && IMPLIED_END.has(t.name) && t.name !== except; t = this.top()) this.removeAt(this.stack.length - 1);
  }
  inForeign(): boolean {
    const t = this.top();
    return !!t && t.foreign && !HTML_POINT.has(t.name);
  }

  // ------------------------------------------------------ formatting list
  private clearAfeToMarker(): void {
    while (this.afe.length) {
      const e = this.afe.pop();
      if (e === null) return;
    }
  }
  private afeAdd(el: El, key: string): void {
    // Noah's Ark: at most three identical entries after the last marker
    let same = 0;
    let first = -1;
    for (let i = this.afe.length - 1; i >= 0 && this.afe[i] !== null; i--)
      if (this.afe[i]!.key === key) {
        same++;
        first = i;
      }
    if (same >= 3) {
      this.afe.splice(first, 1);
    }
    this.afe.push(el);
    el.key = key;
  }
  private afeLast(name: string): number {
    for (let i = this.afe.length - 1; i >= 0 && this.afe[i] !== null; i--) if (this.afe[i]!.name === name) return i;
    return -1;
  }
  private reconstruct(): void {
    if (!this.afe.length) return;
    let i = this.afe.length - 1;
    const last = this.afe[i];
    if (last === null || last!.open) return;
    while (i > 0 && this.afe[i - 1] !== null && !this.afe[i - 1]!.open) i--;
    this.rebuilt += this.afe.length - i;
    if (this.rebuilt > MAX_HTML_REBUILT) this.trip();
    this.reconstructing = true;
    for (; i < this.afe.length; i++) {
      const old = this.afe[i]!;
      const el = this.push(old.name);
      el.key = old.key;
      this.afe[i] = el;
    }
    this.reconstructing = false;
  }

  /** The adoption agency algorithm, on the stack and the formatting list (the tree moves don't change what is open) */
  private adoption(name: string): void {
    const t = this.top();
    if (t && this.isHtml(t, name) && !this.afe.includes(t)) return this.removeAt(this.stack.length - 1);
    for (let outer = 0; outer < 8; outer++) {
      const ai = this.afeLast(name);
      if (ai < 0) return this.anyOtherEnd(name);
      const fe = this.afe[ai]!;
      const fi = this.stack.indexOf(fe);
      if (fi < 0) {
        this.afe.splice(ai, 1);
        return;
      }
      // in the stack but not in scope: ignored
      if (!this.stackHasInScope(fe)) return;
      let fb = -1;
      for (let i = fi + 1; i < this.stack.length; i++)
        if (this.special(this.stack[i]!)) {
          fb = i;
          break;
        }
      if (fb < 0) {
        this.popTo(fi);
        const k = this.afe.indexOf(fe);
        if (k >= 0) this.afe.splice(k, 1);
        return;
      }
      const furthest = this.stack[fb]!;
      let bookmark = ai;
      let nodeIdx = fb;
      let lastNode = furthest;
      for (let inner = 1; ; inner++) {
        nodeIdx--;
        const node = this.stack[nodeIdx]!;
        if (node === fe) break;
        let k = this.afe.indexOf(node);
        if (inner > 3 && k >= 0) {
          this.afe.splice(k, 1);
          if (k < bookmark) bookmark--;
          k = -1;
        }
        if (k < 0) {
          this.removeAt(nodeIdx);
          continue;
        }
        // the clone takes the node's place, and its run
        const clone: El = { name: node.name, foreign: node.foreign, free: false, open: true, run: node.run };
        if (node.free) this.counted++;
        if (node.md) this.others++;
        node.open = false;
        this.stack[nodeIdx] = clone;
        this.afe[k] = clone;
        clone.key = node.key;
        if (lastNode === furthest) bookmark = k + 1;
        lastNode = clone;
      }
      // a clone of the formatting element goes inside the furthest block
      const clone: El = { name: fe.name, foreign: false, free: false, open: true, run: 0 };
      const key = fe.key;
      const fk = this.afe.indexOf(fe);
      if (fk >= 0) {
        this.afe.splice(fk, 1);
        if (fk < bookmark) bookmark--;
      }
      this.afe.splice(Math.min(bookmark, this.afe.length), 0, clone);
      clone.key = key;
      const feAt = this.stack.indexOf(fe);
      fe.open = false;
      this.stack.splice(feAt, 1);
      if (!fe.free) this.counted--;
      if (fe.md) this.others++;
      if (fe.run && fe.run === this.run) this.pending--;
      const fbAt = this.stack.indexOf(furthest);
      this.stack.splice(fbAt + 1, 0, clone);
      this.counted++;
      if (this.counted > MAX_HTML_DEPTH) this.trip();
    }
  }
  private stackHasInScope(target: El): boolean {
    for (let i = this.stack.length - 1; i >= 0; i--) {
      const el = this.stack[i]!;
      if (el === target) return true;
      if (this.boundary(el, "default")) return false;
    }
    return false;
  }

  // ----------------------------------------------------- insertion modes
  /** The insertion mode the stack implies ("reset the insertion mode appropriately") */
  private mode(): string {
    for (let i = this.stack.length - 1; i >= 0; i--) {
      const el = this.stack[i]!;
      if (el.foreign) continue;
      switch (el.name) {
        case "select":
          return "select";
        case "td":
        case "th":
          return "cell";
        case "tr":
          return "row";
        case "tbody":
        case "thead":
        case "tfoot":
          return "tbody";
        case "caption":
          return "caption";
        case "colgroup":
          return "colgroup";
        case "table":
          return "table";
        case "template":
          return "body";
      }
    }
    return "body";
  }
  private clearBackTo(names: Set<string>): void {
    for (let t = this.top(); t && !(!t.foreign && names.has(t.name)); t = this.top()) this.removeAt(this.stack.length - 1);
  }
  private closeCell(): void {
    this.generateImplied();
    this.popUntil((el) => !el.foreign && (el.name === "td" || el.name === "th"));
  }

  // ------------------------------------------------------------- tokens
  private text(text: string): void {
    if (this.aborted || this.inForeign()) return;
    const mode = this.mode();
    const t = this.top();
    if (
      (mode === "table" || mode === "tbody" || mode === "row") &&
      t &&
      !t.foreign &&
      (t.name === "table" || t.name === "tbody" || t.name === "thead" || t.name === "tfoot" || t.name === "tr")
    ) {
      // table text: only non-whitespace is foster-parented, with the formatting reopened
      if (/^[ \t\n\f\r]*$/.test(text)) return;
    }
    if (mode === "select") return;
    this.reconstruct();
  }

  private tag(t: Tag, raw: boolean): void {
    if (this.aborted) return;
    if (t.closing) this.endTag(t.name);
    else this.startTag(t, raw);
  }

  private startTag(t: Tag, raw: boolean): void {
    const name = t.name;
    const cur = this.top();
    // foreign content: a child of svg/math, unless it breaks out or sits in an integration point
    if (cur && cur.foreign && !HTML_POINT.has(cur.name) && !(MATH_TEXT.has(cur.name) && name !== "mglyph" && name !== "malignmark")) {
      const breaks = BREAKOUT.has(name) || (name === "font" && t.attrNames.some((a) => a === "color" || a === "face" || a === "size"));
      if (!breaks) {
        if (!t.selfClosing) this.push(name, true, raw);
        return;
      }
      // back to HTML: the foreign elements close
      for (let c = this.top(); c && c.foreign && !HTML_POINT.has(c.name) && !MATH_TEXT.has(c.name); c = this.top()) this.removeAt(this.stack.length - 1);
    }
    if (name === "html" || name === "body" || name === "head") return;
    const mode = this.mode();
    if (this.tableStart(t, raw, mode)) return;
    if (name === "svg" || name === "math") {
      this.reconstruct();
      if (!t.selfClosing) this.push(name, true, raw);
      return;
    }
    if (mode === "select") {
      if (name === "option") {
        const top = this.top();
        if (top && this.isHtml(top, "option")) this.removeAt(this.stack.length - 1);
        this.push(name, false, raw);
        return;
      }
      if (name === "optgroup") {
        let top = this.top();
        if (top && this.isHtml(top, "option")) this.removeAt(this.stack.length - 1);
        top = this.top();
        if (top && this.isHtml(top, "optgroup")) this.removeAt(this.stack.length - 1);
        this.push(name, false, raw);
        return;
      }
      if (name === "select") {
        const i = this.inScope((n) => n === "select", "select");
        if (i >= 0) this.popTo(i);
        return;
      }
      // newer browsers parse most markup inside a select; when in doubt, as in body
    }
    if (CLOSES_P.has(name)) {
      if (name === "li" || name === "dd" || name === "dt") {
        // closes the nearest item of its kind, walking past what the parser walks past
        const same = name === "li" ? (n: string) => n === "li" : (n: string) => n === "dd" || n === "dt";
        for (let i = this.stack.length - 1; i >= 0; i--) {
          const el = this.stack[i]!;
          if (!el.foreign && same(el.name)) {
            this.generateImplied(el.name);
            this.popTo(i);
            break;
          }
          if (this.special(el) && !(!el.foreign && (el.name === "address" || el.name === "div" || el.name === "p"))) break;
        }
      }
      this.closeP();
      if (HEADINGS.has(name)) {
        const top = this.top();
        if (top && !top.foreign && HEADINGS.has(top.name)) this.removeAt(this.stack.length - 1);
      }
      if (name === "hr") return;
      if (name === "xmp") this.reconstruct();
      this.push(name, false, raw);
      return;
    }
    if (name === "button") {
      const i = this.inScope((n) => n === "button");
      if (i >= 0) {
        this.generateImplied();
        this.popTo(i);
      }
    }
    if (name === "a") {
      const ai = this.afeLast("a");
      if (ai >= 0) {
        const old = this.afe[ai]!;
        this.adoption("a");
        const k = this.afe.indexOf(old);
        if (k >= 0) {
          this.afe.splice(k, 1);
        }
        const s = this.stack.indexOf(old);
        if (s >= 0) this.removeAt(s);
      }
    }
    if (name === "nobr") {
      this.reconstruct();
      if (this.inScope((n) => n === "nobr") >= 0) this.adoption("nobr");
    }
    if (name === "option" || name === "optgroup") {
      const top = this.top();
      if (top && this.isHtml(top, "option")) this.removeAt(this.stack.length - 1);
    }
    if (name === "rb" || name === "rtc" || name === "rt" || name === "rp") {
      if (this.inScope((n) => n === "ruby") >= 0) this.generateImplied(name === "rt" || name === "rp" ? "rtc" : undefined);
    }
    if (RECONSTRUCTS.has(name) || !NO_RECONSTRUCT.has(name)) this.reconstruct();
    if (VOID.has(name)) return;
    const el = this.push(name, false, raw);
    if (FORMATTING.has(name)) this.afeAdd(el, name + "\0" + t.attrs);
    if (name === "applet" || name === "marquee" || name === "object" || name === "template") this.afe.push(null);
  }

  /** Start tags in the table insertion modes; true when handled */
  private tableStart(t: Tag, raw: boolean, mode: string): boolean {
    const name = t.name;
    const tableish = /^(?:caption|col|colgroup|tbody|tfoot|thead|tr|td|th)$/.test(name);
    if (mode === "cell" || mode === "caption") {
      if (!tableish) return false;
      const want = mode === "cell" ? (n: string) => n === "td" || n === "th" : (n: string) => n === "caption";
      if (this.inScope(want, "table") < 0) return true; // ignored
      if (mode === "cell") this.closeCell();
      else this.popUntil((el) => !el.foreign && el.name === "caption");
      return this.tableStart(t, raw, this.mode());
    }
    if (mode === "row") {
      if (name === "td" || name === "th") {
        this.clearBackTo(words("tr template html"));
        this.push(name, false, raw);
        this.afe.push(null);
        return true;
      }
      if (tableish || name === "table") {
        if (this.inScope((n) => n === "tr", "table") < 0) return true;
        this.clearBackTo(words("tr template html"));
        this.removeAt(this.stack.length - 1);
        return this.tableStart(t, raw, this.mode());
      }
      return false;
    }
    if (mode === "tbody") {
      if (name === "tr") {
        this.clearBackTo(words("tbody thead tfoot template html"));
        this.push(name, false, raw);
        return true;
      }
      if (name === "td" || name === "th") {
        this.clearBackTo(words("tbody thead tfoot template html"));
        this.push("tr");
        return this.tableStart(t, raw, "row");
      }
      if (tableish || name === "table") {
        if (this.inScope((n) => n === "tbody" || n === "thead" || n === "tfoot", "table") < 0) return true;
        this.clearBackTo(words("tbody thead tfoot template html"));
        this.removeAt(this.stack.length - 1);
        return this.tableStart(t, raw, this.mode());
      }
      return false;
    }
    if (mode === "colgroup") {
      if (name === "col") return true;
      const top = this.top();
      if (top && this.isHtml(top, "colgroup")) {
        this.removeAt(this.stack.length - 1);
        return this.tableStart(t, raw, this.mode());
      }
      return false;
    }
    if (mode === "table") {
      const back = words("table template html");
      if (name === "caption") {
        this.clearBackTo(back);
        this.afe.push(null);
        this.push(name, false, raw);
        return true;
      }
      if (name === "colgroup" || name === "col") {
        this.clearBackTo(back);
        this.push("colgroup", false, raw && name === "colgroup");
        return true;
      }
      if (name === "tbody" || name === "thead" || name === "tfoot") {
        this.clearBackTo(back);
        this.push(name, false, raw);
        return true;
      }
      if (name === "tr" || name === "td" || name === "th") {
        this.clearBackTo(back);
        this.push("tbody");
        return this.tableStart(t, raw, "tbody");
      }
      if (name === "table") {
        const i = this.inScope((n) => n === "table", "table");
        if (i < 0) return true;
        this.popTo(i);
        return this.tableStart(t, raw, this.mode());
      }
      return false; // anything else: as in body, foster-parented
    }
    // in body, table parts out of place are ignored
    return tableish;
  }

  private endTag(name: string): void {
    const t = this.top();
    if (!t) return;
    if (t.foreign) {
      // foreign end tags close the nearest foreign element of the name; at an HTML element, the HTML rules apply
      for (let i = this.stack.length - 1; i >= 0; i--) {
        const el = this.stack[i]!;
        if (el.name === name && (el.foreign || i === this.stack.length - 1)) return this.popTo(i);
        if (!el.foreign) break;
      }
      if (this.stack.every((el) => el.foreign)) return;
    }
    if (name === "br") return this.startTag({ name: "br", closing: false, selfClosing: false, attrs: "", attrNames: [] }, false);
    if (name === "html" || name === "body" || name === "head" || name === "form") return;
    const mode = this.mode();
    if (this.tableEnd(name, mode)) return;
    if (name === "p") {
      const i = this.inScope((n) => n === "p", "button");
      if (i >= 0) {
        this.generateImplied("p");
        this.popTo(i);
      }
      return;
    }
    if (name === "li" || name === "dd" || name === "dt") {
      const i = this.inScope((n) => n === name, name === "li" ? "list" : "default");
      if (i >= 0) this.popTo(i);
      return;
    }
    if (HEADINGS.has(name)) {
      const i = this.inScope((n) => HEADINGS.has(n));
      if (i >= 0) this.popTo(i);
      return;
    }
    if (BLOCK_END.has(name)) {
      const i = this.inScope((n) => n === name);
      if (i >= 0) this.popTo(i);
      return;
    }
    if (name === "applet" || name === "marquee" || name === "object") {
      const i = this.inScope((n) => n === name);
      if (i >= 0) this.popTo(i);
      return;
    }
    if (name === "template") {
      for (let i = this.stack.length - 1; i >= 0; i--) if (this.isHtml(this.stack[i]!, "template")) return this.popTo(i);
      return;
    }
    if (mode === "select") {
      if (name === "option") {
        const top = this.top();
        if (top && this.isHtml(top, "option")) this.removeAt(this.stack.length - 1);
        return;
      }
      if (name === "optgroup") {
        const s = this.stack;
        if (s.length > 1 && this.isHtml(s[s.length - 1]!, "option") && this.isHtml(s[s.length - 2]!, "optgroup")) this.removeAt(s.length - 1);
        const top = this.top();
        if (top && this.isHtml(top, "optgroup")) this.removeAt(this.stack.length - 1);
        return;
      }
      if (name === "select") {
        const i = this.inScope((n) => n === "select", "select");
        if (i >= 0) this.popTo(i);
        return;
      }
    }
    if (FORMATTING.has(name)) return this.adoption(name);
    this.anyOtherEnd(name);
  }

  private anyOtherEnd(name: string): void {
    for (let i = this.stack.length - 1; i >= 0; i--) {
      const el = this.stack[i]!;
      if (!el.foreign && el.name === name) {
        this.generateImplied(name);
        return this.popTo(i);
      }
      if (this.special(el)) return;
    }
  }

  /** End tags in the table insertion modes; true when handled */
  private tableEnd(name: string, mode: string): boolean {
    const inTable = (n: string) => this.inScope((x) => x === n, "table");
    if (mode === "cell") {
      if (name === "td" || name === "th") {
        const i = inTable(name);
        if (i >= 0) {
          this.generateImplied();
          this.popTo(i);
        }
        return true;
      }
      if (/^(?:body|caption|col|colgroup|html)$/.test(name)) return true;
      if (/^(?:table|tbody|tfoot|thead|tr)$/.test(name)) {
        if (inTable(name) < 0) return true;
        this.closeCell();
        return this.tableEnd(name, this.mode());
      }
      return false;
    }
    if (mode === "caption") {
      if (name === "caption" || name === "table") {
        const i = inTable("caption");
        if (i < 0) return true;
        this.popTo(i);
        return name === "table" ? this.tableEnd(name, this.mode()) : true;
      }
      return /^(?:body|col|colgroup|html|tbody|td|tfoot|th|thead|tr)$/.test(name);
    }
    if (mode === "row") {
      if (name === "tr" || name === "table" || name === "tbody" || name === "tfoot" || name === "thead") {
        if (name !== "tr" && name !== "table" && inTable(name) < 0) return true;
        const i = inTable("tr");
        if (i < 0) return true;
        this.popTo(i);
        return name === "tr" ? true : this.tableEnd(name, this.mode());
      }
      return /^(?:body|caption|col|colgroup|html|td|th)$/.test(name);
    }
    if (mode === "tbody") {
      if (name === "tbody" || name === "tfoot" || name === "thead") {
        const i = inTable(name);
        if (i >= 0) this.popTo(i);
        return true;
      }
      if (name === "table") {
        const i = this.inScope((n) => n === "tbody" || n === "thead" || n === "tfoot", "table");
        if (i < 0) return true;
        this.popTo(i);
        return this.tableEnd(name, this.mode());
      }
      return /^(?:body|caption|col|colgroup|html|td|th|tr)$/.test(name);
    }
    if (mode === "colgroup") {
      if (name === "colgroup") {
        const top = this.top();
        if (top && this.isHtml(top, "colgroup")) this.removeAt(this.stack.length - 1);
        return true;
      }
      if (name === "col") return true;
      const top = this.top();
      if (top && this.isHtml(top, "colgroup")) {
        this.removeAt(this.stack.length - 1);
        return this.tableEnd(name, this.mode());
      }
      return false;
    }
    if (mode === "table") {
      if (name === "table") {
        const i = inTable("table");
        if (i >= 0) this.popTo(i);
        return true;
      }
      return /^(?:body|caption|col|colgroup|html|tbody|td|tfoot|th|thead|tr)$/.test(name);
    }
    return false;
  }

  // ------------------------------------------------------------ runs
  /** Raw HTML read since `beginRun`: start tags still open count toward the backstop */
  beginRun(): void {
    this.run++;
    this.pending = 0;
  }
  endRun(): void {
    // already checked tag by tag, live: tags + pending never passed the limit
    this.tags += this.pending;
    this.pending = 0;
  }

  // ----------------------------------------------------------- rollback
  /** Before a raw-HTML token: what reading it may change */
  save() {
    const { counted, tags, rebuilt, pending, others } = this;
    return { stack: this.stack.slice(), afe: this.afe.slice(), counted, tags, rebuilt, pending, others, tokenizer: this.tokenizer.save() };
  }
  /** The token tripped a limit and is shown as text: the browser never sees it, so neither does the model */
  load(saved: ReturnType<TreeModel["save"]>): void {
    this.stack.length = 0;
    for (const el of saved.stack) {
      el.open = true;
      this.stack.push(el);
    }
    this.afe = saved.afe;
    this.counted = saved.counted;
    this.tags = saved.tags;
    this.rebuilt = saved.rebuilt;
    this.pending = saved.pending;
    this.others = saved.others;
    this.tokenizer.load(saved.tokenizer);
    this.aborted = false;
  }

  /**
   * Once a limit has tripped, the browser would still reopen what's left in
   * its formatting list into every later paragraph. Returns end tags that
   * empty the list's reopenable tail, last first (each `</b>` removes the
   * newest b entry), read into the model; "" when there's nothing to empty or
   * the end tags can't (an entry the parser won't let go of, until the list
   * changes again).
   */
  drain(): string {
    let out = "";
    for (;;) {
      const n = this.afe.length;
      const last = this.afe[n - 1];
      if (!last || last.open || (n === this.stuckAt && last === this.stuckOn)) return out;
      for (let i = n - 1; i >= 0; i--) {
        const e = this.afe[i];
        if (!e || e.open) break;
        const end = `</${e.name}>`;
        out += end;
        this.tokenizer.feed(end, false);
      }
      if (this.afe.length >= n) {
        this.stuckAt = n;
        this.stuckOn = last;
      }
    }
  }
  private stuckAt = -1;
  private stuckOn: El | null = null;

  /**
   * Past the limits, with the formatting list empty and only markdown's own
   * elements open, what follows is markdown's well-formed output and escaped
   * text: every formatting element it opens it also closes, so nothing can be
   * reopened again and the model needn't read the rest.
   */
  settled(): boolean {
    return this.over && this.afe.length === 0 && this.others === 0;
  }
}

interface Env {
  htmlOver?: boolean;
  [k: string | symbol]: unknown;
}

const escape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/**
 * Renders as markdown-it does, reading the output into the tree model as it
 * goes, and shows each raw-HTML token as text once the model has passed its
 * limits (then for the rest of the document: what follows may depend on it).
 */
export function capHtmlDepth(md: MarkdownIt): void {
  const renderer = md.renderer;
  const rules = renderer.rules;
  // raw HTML rendered elsewhere (callout titles) follows the same switch
  rules.html_inline = (tokens, idx, _o, env) => ((env as Env | undefined)?.htmlOver ? escape(tokens[idx]!.content) : tokens[idx]!.content);
  renderer.render = function (tokens, options, rawEnv) {
    const env: Env = rawEnv ?? {};
    const model = new TreeModel();
    const owners: El[][] = [];
    let out = "";
    const markup = (tok: Token, list: Token[], idx: number): string => {
      const rule = rules[tok.type];
      return rule ? rule(list, idx, options, env, this) : this.renderToken(list, idx, options);
    };
    /** Output the browser reads as it is: markdown's own markup, and raw HTML shown as text */
    let settled = false;
    const put = (html: string, tok?: Token) => {
      if (settled) {
        out += html;
        return;
      }
      if (model.over) {
        out += model.drain();
        settled = model.settled();
      }
      out += html;
      if (tok?.nesting === 1) {
        const els: El[] = [];
        owners.push(els);
        model.owner = els;
        model.tokenizer.feed(html, false);
        model.owner = null;
      } else {
        model.tokenizer.feed(html, false);
        if (tok?.nesting === -1) {
          const els = owners.pop();
          if (els) model.release(els);
        }
      }
      if (model.over) env.htmlOver = true;
    };
    /** A raw-HTML token: as HTML while it stays within the limits, else as text (as `shown`) */
    const raw = (content: string, shown: () => string) => {
      if (!model.over) {
        const saved = model.save();
        model.inRaw = true;
        model.tokenizer.feed(content, true);
        model.inRaw = false;
        if (!model.over) {
          out += content;
          return;
        }
        model.load(saved);
        env.htmlOver = true;
      }
      put(shown());
    };
    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i]!;
      if (tok.type === "inline") {
        const children = tok.children ?? [];
        model.beginRun();
        for (let k = 0; k < children.length; k++) {
          const c = children[k]!;
          if (c.type === "html_inline") raw(c.content, () => escape(c.content));
          else put(markup(c, children, k), c);
        }
        model.endRun();
      } else if (tok.type === "html_block") {
        model.beginRun();
        raw(tok.content, () => `<p>${escape(tok.content.trimEnd())}</p>\n`);
        model.endRun();
      } else put(markup(tok, tokens, i), tok);
    }
    return out;
  };
}
