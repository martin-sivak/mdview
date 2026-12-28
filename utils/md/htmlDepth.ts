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
  /** counted toward the start-tag backstop (left open when its run of raw HTML ended) */
  tagged?: boolean;
}

// every element built the same way, with every field, so the engine keeps one shape for them all
const newEl = (name: string, foreign: boolean, free: boolean, run: number): El => ({
  name,
  foreign,
  free,
  open: true,
  run,
  key: undefined,
  md: free,
  tagged: false,
});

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

// A whole, plain tag in one piece (the usual case, and all of markdown's own markup), read at once
// instead of a character at a time. Anything unusual (quotes in names, `a="1"b`, `/ >`) doesn't match
// and goes through the state machine, which this agrees with wherever it matches.
const PLAIN_TAG =
  /(\/?)([A-Za-z][^ \t\n\f\r/>]*)((?:[ \t\n\f\r]+[^ \t\n\f\r"'>/=]+(?:[ \t\n\f\r]*=[ \t\n\f\r]*(?:"[^"]*"|'[^']*'|[^ \t\n\f\r"'=<>`]+))?)*)[ \t\n\f\r]*(\/?)>/y;
const NO_NAMES: string[] = [];
// markdown's own markup from custom rules: lowercase names, attributes with escaped values
const SHAPE_TAG = /<(\/?)([a-z][a-z0-9-]*)(?:\s[^<>]*)?\/?>/g;
const ATTR_NAME = /[ \t\n\f\r]+([^ \t\n\f\r"'>/=]+)/g;
/** The attributes as the state machine collects them for Noah's Ark: whitespace outside values dropped */
const attrKey = (attrs: string) => attrs.replace(/("[^"]*"|'[^']*')|[ \t\n\f\r]+/g, (_, q: string | undefined) => q ?? "");

const TR_BACK = words("tr template html");
const TBODY_BACK = words("tbody thead tfoot template html");
const TABLE_BACK = words("table template html");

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
  private plain: Tag = { name: "", closing: false, selfClosing: false, attrs: "", attrNames: [] };
  private attr = "";
  private tagRaw = false;
  private markup = "";
  private tail = "";
  private rawName = "";
  constructor(
    private onTag: (t: Tag, raw: boolean) => void,
    private onText: (src: string, start: number, end: number) => void,
    private inForeign: () => boolean,
  ) {}

  /** null when between tags and text, the usual case: then nothing in progress needs keeping */
  save() {
    if (this.s === S.Data) return null;
    const { s, attr, tagRaw, markup, tail, rawName } = this;
    return { s, attr, tagRaw, markup, tail, rawName, tag: { ...this.tag, attrNames: [...this.tag.attrNames] } };
  }
  load(saved: ReturnType<Tokenizer["save"]>): void {
    if (saved) Object.assign(this, saved);
    else this.s = S.Data;
  }

  private begin(closing: boolean): void {
    this.tag = { name: "", closing, selfClosing: false, attrs: "", attrNames: [] };
  }
  private emit(): void {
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
  }

  /** between tags and text, where markup can be read as tags without scanning it */
  get inData(): boolean {
    return this.s === S.Data;
  }

  feed(src: string, raw: boolean): void {
    // text and plain tags, the bulk of any document, in a small loop; everything else in the state machine
    if (this.s !== S.Data) return this.run(src, 0, raw);
    const n = src.length;
    let i = 0;
    for (;;) {
      const lt = src.indexOf("<", i);
      if (lt < 0) {
        if (i < n) this.onText(src, i, n);
        return;
      }
      if (lt > i) this.onText(src, i, lt);
      this.tagRaw = raw;
      if (!this.plainTag(src, lt + 1)) {
        this.s = S.TagOpen;
        return this.run(src, lt + 1, raw);
      }
      i = PLAIN_TAG.lastIndex;
      if (this.s !== S.Data) return this.run(src, i, raw);
    }
  }

  /** Reads a plain tag starting after its `<`, if there is one; PLAIN_TAG.lastIndex is then past it */
  private plainTag(src: string, at: number): boolean {
    const c = src[at];
    if (c === undefined || !(isAlpha(c) || c === "/")) return false;
    PLAIN_TAG.lastIndex = at;
    const m = PLAIN_TAG.exec(src);
    if (!m) return false;
    const end = PLAIN_TAG.lastIndex;
    const name = m[2]!.toLowerCase();
    const attrs = m[3]!;
    // one object for every plain tag: the model reads a tag and keeps none of it
    const t = (this.tag = this.plain);
    t.name = name;
    t.closing = m[1] === "/";
    t.selfClosing = m[4] === "/";
    // only formatting elements compare attributes, and only font's names matter (in svg/math)
    t.attrs = attrs && FORMATTING.has(name) ? attrKey(attrs) : "";
    t.attrNames = attrs && name === "font" ? Array.from(attrs.matchAll(ATTR_NAME), (a) => a[1]!.toLowerCase()) : NO_NAMES;
    this.attr = "";
    this.emit();
    // the callbacks may have run other regexes
    PLAIN_TAG.lastIndex = end;
    return true;
  }

  private run(src: string, i: number, raw: boolean): void {
    const n = src.length;
    while (i < n) {
      const c = src[i]!;
      switch (this.s) {
        case S.Data: {
          const lt = src.indexOf("<", i);
          const end = lt < 0 ? n : lt;
          if (end > i) this.onText(src, i, end);
          if (lt < 0) return;
          i = lt + 1;
          this.s = S.TagOpen;
          this.tagRaw = raw;
          break;
        }
        case S.TagOpen:
          if (this.plainTag(src, i)) {
            i = PLAIN_TAG.lastIndex;
            break;
          }
          if (c === "!") {
            this.s = S.Markup;
            this.markup = "";
            i++;
          } else if (c === "/") {
            this.s = S.EndTagOpen;
            i++;
          } else if (isAlpha(c)) {
            this.begin(false);
            this.s = S.TagName;
          } else if (c === "?") {
            this.s = S.Bogus;
            i++;
          } else {
            this.onText("<", 0, 1);
            this.s = S.Data;
          }
          break;
        case S.EndTagOpen:
          if (isAlpha(c)) {
            this.begin(true);
            this.s = S.TagName;
          } else if (c === ">") {
            this.s = S.Data;
            i++;
          } else this.s = S.Bogus;
          break;
        case S.TagName:
          if (isSpace(c)) this.s = S.BeforeAttr;
          else if (c === "/") this.s = S.SelfClosing;
          else if (c === ">") this.emit();
          else this.tag.name += c.toLowerCase();
          i++;
          break;
        case S.BeforeAttr:
          if (isSpace(c)) i++;
          else if (c === "/") {
            this.s = S.SelfClosing;
            i++;
          } else if (c === ">") {
            this.emit();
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
            this.emit();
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
            this.run(carried, 0, raw);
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
  /** reading a markdown block's opening markup: its elements are markdown's own */
  owning = false;
  /** markdown's own elements, of all the blocks still open in the token stream, innermost last */
  private owned: El[] = [];
  /** where the innermost open block's elements start in `owned` */
  private starts: number[] = [];
  run = 0;
  /** start tags of the current run still open, toward the backstop */
  private pending = 0;
  private reconstructing = false;
  readonly tokenizer: Tokenizer;

  constructor() {
    this.tokenizer = new Tokenizer(
      (t, raw) => this.tag(t, raw),
      (src, start, end) => this.text(src, start, end),
      () => this.inForeign(),
    );
  }

  // ------------------------------------------------------------------ stack
  private top(): El | undefined {
    return this.stack[this.stack.length - 1];
  }
  private push(name: string, foreign = false, raw = false): El {
    const free = this.owning && !this.reconstructing;
    this.touch();
    const el = newEl(name, foreign, free, raw ? this.run : 0);
    if (!free) this.others++;
    this.stack.push(el);
    if (raw && (foreign || !SELF_LIMITING.has(name))) {
      this.runEls.push(el);
      if (++this.pending + this.tags > MAX_HTML_TAGS) this.trip();
    }
    if (free) this.owned.push(el);
    else this.counted++;
    if (this.counted > MAX_HTML_DEPTH) this.trip();
    return el;
  }
  private trip(): void {
    this.over = true;
    if (this.inRaw) this.aborted = true;
  }
  private removeAt(i: number): void {
    this.touch();
    const [el] = this.stack.splice(i, 1);
    if (!el) return;
    el.open = false;
    if (!el.free) this.counted--;
    if (!el.md) this.others--;
    // closed by its own end tag, written in the source: no longer counts toward the backstop. Implied
    // closes and side effects keep counting, so a mistake in the model's trickier paths stays bounded
    if (el.tagged && this.closing === el.name) {
      el.tagged = false;
      this.tags--;
      this.untagged.push(el);
    }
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
  /** A markdown block opens in the token stream */
  openBlock(): void {
    this.starts.push(this.owned.length);
    this.owning = true;
  }
  /** A markdown block closed in the token stream: what of it is still open now counts */
  release(): void {
    const from = this.starts.pop();
    if (from === undefined) return;
    for (let i = from; i < this.owned.length; i++) {
      const el = this.owned[i]!;
      if (el.open && el.free) {
        el.free = false;
        this.counted++;
      }
    }
    this.owned.length = from;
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
      this.touch();
      const e = this.afe.pop();
      if (e === null) return;
    }
  }
  private afeAdd(el: El, key: string): void {
    this.touch();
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
  private marker(): void {
    this.touch();
    this.afe.push(null);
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
    this.touch();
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
    this.touch();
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
        const clone = newEl(node.name, node.foreign, false, node.run);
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
      const clone = newEl(fe.name, false, false, 0);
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
  private text(src: string, start: number, end: number): void {
    // most text has nothing to reopen: decide that first, it's the cheap part
    const last = this.afe[this.afe.length - 1];
    if (!last || last.open || this.aborted || this.inForeign()) return;
    const text = src.slice(start, end);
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
    if (t.closing) {
      this.closing = raw && !t.selfClosing ? t.name : "";
      this.endTag(t.name);
      this.closing = "";
    } else this.startTag(t, raw);
  }
  /** Only markdown's own elements open, and quiet */
  pristine(): boolean {
    return this.others === 0 && this.quiet();
  }
  /** Nothing in the formatting list a tag or text could reopen, evict (Noah's Ark) or close (`<a>`), between tags */
  quiet(): boolean {
    const n = this.afe.length;
    return (n === 0 || this.afe[n - 1] === null) && this.tokenizer.inData && !this.aborted;
  }
  /** A tag of markdown's own, known from its token: what the tokenizer would read from the rendered markup */
  markupTag(name: string, closing: boolean, selfClosing: boolean): void {
    const t = this.reused;
    t.name = name;
    t.closing = closing;
    t.selfClosing = selfClosing;
    this.tag(t, false);
  }
  /** a newline of markdown's own between tags */
  newline(): void {
    this.text("\n", 0, 1);
  }
  private reused: Tag = { name: "", closing: false, selfClosing: false, attrs: "", attrNames: [] };
  /** the raw end tag being read, whose own element it uncounts */
  private closing = "";
  /** elements uncounted during the raw token being read, to recount on rollback */
  private untagged: El[] = [];
  /** raw start tags of the current run that count toward the backstop if still open when it ends */
  private runEls: El[] = [];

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
          this.touch();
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
    if (name === "applet" || name === "marquee" || name === "object" || name === "template") this.marker();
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
        this.clearBackTo(TR_BACK);
        this.push(name, false, raw);
        this.marker();
        return true;
      }
      if (tableish || name === "table") {
        if (this.inScope((n) => n === "tr", "table") < 0) return true;
        this.clearBackTo(TR_BACK);
        this.removeAt(this.stack.length - 1);
        return this.tableStart(t, raw, this.mode());
      }
      return false;
    }
    if (mode === "tbody") {
      if (name === "tr") {
        this.clearBackTo(TBODY_BACK);
        this.push(name, false, raw);
        return true;
      }
      if (name === "td" || name === "th") {
        this.clearBackTo(TBODY_BACK);
        this.push("tr");
        return this.tableStart(t, raw, "row");
      }
      if (tableish || name === "table") {
        if (this.inScope((n) => n === "tbody" || n === "thead" || n === "tfoot", "table") < 0) return true;
        this.clearBackTo(TBODY_BACK);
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
      const back = TABLE_BACK;
      if (name === "caption") {
        this.clearBackTo(back);
        this.marker();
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
    this.runEls.length = 0;
  }
  endRun(): void {
    // already checked tag by tag, live: tags + pending never passed the limit
    this.tags += this.pending;
    this.pending = 0;
    for (const el of this.runEls) if (el.open) el.tagged = true;
    this.runEls.length = 0;
  }

  // ----------------------------------------------------------- rollback
  /**
   * Before a raw-HTML token: what reading it may change. The stack and the
   * formatting list are copied only if the token changes them (`touch`), so
   * a token that opens nothing, or the many that never trip, cost no copy.
   */
  save() {
    const { counted, tags, rebuilt, pending, others } = this;
    this.untagged.length = 0;
    this.copyOnWrite = true;
    this.savedStack = this.savedAfe = null;
    const runEls = this.runEls.length;
    return { counted, tags, rebuilt, pending, others, runEls, tokenizer: this.tokenizer.save() };
  }
  /** The raw token was read without tripping: what it changed stands */
  commit(): void {
    this.copyOnWrite = false;
    this.savedStack = this.savedAfe = null;
  }
  private copyOnWrite = false;
  private savedStack: El[] | null = null;
  private savedAfe: (El | null)[] | null = null;
  /** Before changing the stack or the formatting list */
  private touch(): void {
    if (!this.copyOnWrite) return;
    this.copyOnWrite = false;
    this.savedStack = this.stack.slice();
    this.savedAfe = this.afe.slice();
  }
  /** The token tripped a limit and is shown as text: the browser never sees it, so neither does the model */
  load(saved: ReturnType<TreeModel["save"]>): void {
    if (this.savedStack) {
      for (const el of this.stack) el.open = false;
      this.stack.length = 0;
      for (const el of this.savedStack) {
        el.open = true;
        this.stack.push(el);
      }
      this.afe = this.savedAfe!;
    }
    this.commit();
    this.counted = saved.counted;
    this.tags = saved.tags;
    this.rebuilt = saved.rebuilt;
    this.pending = saved.pending;
    this.others = saved.others;
    this.runEls.length = saved.runEls;
    for (const el of this.untagged) el.tagged = true;
    this.untagged.length = 0;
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
  /** read everything into the model, skipping nothing it can prove changes nothing (tests compare the two) */
  htmlDepthExact?: boolean;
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
    let out = "";
    const markup = (tok: Token, list: Token[], idx: number): string => {
      const rule = rules[tok.type];
      return rule ? rule(list, idx, options, env, this) : this.renderToken(list, idx, options);
    };
    /** Output the browser reads as it is: markdown's own markup, and raw HTML shown as text */
    let settled = false;
    const shortcuts = !env.htmlDepthExact;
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
      // a tight list's paragraphs: no markup, open and close alike
      if (tok?.hidden) return;
      if (tok && shortcuts && model.pristine()) {
        // a single tag (most tokens) is kept as its name, a custom rule's tags as a list
        const tags = plain(html, tok) >= 0 ? tok.tag : shape(html, tok.nesting);
        if (tags !== null) {
          if (tok.nesting === 1) {
            later.push(tags);
            return;
          }
          if (tok.nesting === 0 && !tags.length) return;
          const top = later[later.length - 1];
          if (tok.nesting === -1 && top !== undefined && closes(top, tags)) {
            later.pop();
            return;
          }
        }
      }
      catchUp();
      if (tok?.nesting === 1) {
        model.openBlock();
        read(html, tok);
        model.owning = false;
      } else if (tok?.nesting === 0) {
        // markdown's own elements inside one token (`<code>` of inline code, a fence's wrappers) close
        // within it: like a block's, they count only if they're somehow left open
        model.openBlock();
        read(html, tok);
        model.owning = false;
        model.release();
      } else {
        read(html, tok);
        if (tok?.nesting === -1) model.release();
      }
      if (model.over) env.htmlOver = true;
    };
    /**
     * Markdown's markup into the model. A token markdown-it renders itself is one tag, maybe with a
     * newline before or after, so it's handed over as that tag without scanning the string: most of
     * the model's time in an ordinary document. Anything else (custom rules, formatting tags with
     * attributes, the tokenizer inside a comment or raw text) is scanned as written.
     */
    const read = (html: string, tok?: Token) => {
      const at = tok ? plain(html, tok) : -1;
      if (at < 0) return model.tokenizer.feed(html, false);
      if (at) model.newline();
      model.markupTag(tok!.tag, tok!.nesting === -1, tok!.nesting === 0 && !!options.xhtmlOut);
      if (html.charCodeAt(html.length - 1) === 10 && html.length > at + 1) model.newline();
    };
    /** Where the tag starts (after a newline or not) if `html` is just what renderToken writes for `tok`, else -1 */
    const plain = (html: string, tok: Token): number => {
      if (!tok.tag || rules[tok.type] || !model.tokenizer.inData || (tok.attrs && FORMATTING.has(tok.tag)) || RAW_TEXT.has(tok.tag)) return -1;
      const at = html.charCodeAt(0) === 10 ? 1 : 0;
      const name = at + (tok.nesting === -1 ? 2 : 1);
      const next = html.charCodeAt(name + tok.tag.length);
      // [\n]<tag[ attrs][ /]>[\n], nothing more
      const ok =
        html.charCodeAt(at) === 60 &&
        (tok.nesting !== -1 || html.charCodeAt(at + 1) === 47) &&
        html.startsWith(tok.tag, name) &&
        (next === 62 || next === 32) &&
        html.indexOf("<", at + 1) < 0;
      return ok ? at : -1;
    };
    /**
     * Markdown's own blocks opened while the model is pristine (only markdown's elements open,
     * nothing to reopen): well-formed, so each is just pushed and later popped by its own close,
     * and the model needn't read them. They're read only when something else needs the model to
     * know where it is (raw HTML, custom markup), as the tags they are, in order.
     */
    const later: (string | string[])[] = [];
    const catchUp = () => {
      for (const tags of later) {
        model.openBlock();
        if (typeof tags === "string") model.markupTag(tags, false, false);
        else for (const tag of tags) model.markupTag(tag, false, false);
        model.owning = false;
      }
      later.length = 0;
    };
    /** Whether a closing token's tags (`closed`, in order) close exactly what an opening one left open */
    const closes = (open: string | string[], closed: string | string[]): boolean => {
      if (typeof open === "string") return typeof closed === "string" ? open === closed : closed.length === 1 && closed[0] === open;
      if (typeof closed === "string") return open.length === 1 && open[0] === closed;
      return open.length === closed.length && open.every((t, i) => t === closed[closed.length - 1 - i]);
    };
    /**
     * What markup from a custom rule (a fence, a table's wrapper, a callout) leaves open (an opening
     * token) or closes (a closing one), innermost last, once what it opens and closes itself is
     * set aside; null when it's anything less plain than ordinary tags (comments, raw text, svg or
     * math, formatting left open, a close it didn't open where it should open, or the reverse).
     */
    const shape = (html: string, nesting: number): string[] | null => {
      if (!model.tokenizer.inData) return null;
      const open: string[] = [];
      const closed: string[] = [];
      let tags = 0;
      SHAPE_TAG.lastIndex = 0;
      for (let m; (m = SHAPE_TAG.exec(html)); tags++) {
        const name = m[2]!;
        if (RAW_TEXT.has(name) || name === "svg" || name === "math") return null;
        if (VOID.has(name)) continue;
        if (!m[1]) open.push(name);
        else if (open.length) {
          if (open.pop() !== name) return null;
        } else closed.push(name);
      }
      // a `<` that isn't one of those tags
      let lt = 0;
      for (let i = html.indexOf("<"); i >= 0; i = html.indexOf("<", i + 1)) lt++;
      if (lt !== tags) return null;
      if (nesting === 1) return closed.length || open.some((n) => FORMATTING.has(n)) ? null : open;
      if (nesting === -1) return open.length ? null : closed;
      return open.length || closed.length ? null : open;
    };
    /** A raw-HTML token: as HTML while it stays within the limits, else as text (as `shown`) */
    const raw = (content: string, shown: () => string) => {
      catchUp();
      if (!model.over) {
        const saved = model.save();
        model.inRaw = true;
        model.tokenizer.feed(content, true);
        model.inRaw = false;
        if (!model.over) {
          model.commit();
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
        if (shortcuts && !settled && model.quiet() && !model.inForeign() && !children.some((c) => c.type === "html_inline")) {
          // markdown's own inline markup, balanced, with nothing in the formatting list to reopen or
          // evict, outside svg and math (where <em> or <code> would close them): it leaves the model
          // as it found it, so it needn't be read (most of a document)
          for (let k = 0; k < children.length; k++) out += markup(children[k]!, children, k);
          continue;
        }
        catchUp();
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
