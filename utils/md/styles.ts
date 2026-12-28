// Customisable look of every Markdown element. A preset and the user's
// overrides are the same kind of object; both compile to CSS scoped to the
// document container, layered on top of the base stylesheet (assets/css/doc.css).

export type Prop =
  | "fontFamily"
  | "fontSize"
  | "fontWeight"
  | "fontStyle"
  | "color"
  | "background"
  | "lineHeight"
  | "letterSpacing"
  | "textTransform"
  | "textAlign"
  | "marginTop"
  | "marginBottom"
  | "padding"
  | "border"
  | "borderBottom"
  | "borderLeft"
  | "borderRadius"
  | "maxWidth"
  | "width"
  | "hyphens"
  | "textDecoration"
  | "headingNumbers";

export type ControlKind = "font" | "length" | "color" | "select" | "text";

export interface PropDef {
  label: string;
  control: ControlKind;
  options?: { value: string; label: string }[];
  placeholder?: string;
  /** CSS property, when it differs from the kebab-cased name */
  css?: string;
}

export const FONTS = [
  { value: "var(--font-sans)", label: "Geist (sans)" },
  { value: "var(--font-serif)", label: "Newsreader (serif)" },
  { value: "var(--font-mono)", label: "Geist Mono" },
  { value: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif', label: "System UI" },
  { value: '-apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif', label: "GitHub system" },
  { value: 'Charter, "Bitstream Charter", "Sitka Text", Cambria, serif', label: "Charter" },
  { value: 'Georgia, "Times New Roman", serif', label: "Georgia" },
  { value: '"Iowan Old Style", "Palatino Linotype", Palatino, "URW Palladio L", serif', label: "Palatino" },
  { value: 'Avenir, "Avenir Next", Montserrat, Corbel, sans-serif', label: "Avenir" },
  { value: 'ui-monospace, "SF Mono", Menlo, Consolas, monospace', label: "System mono" },
  { value: "inherit", label: "Inherit" },
];

export const PROPS: Record<Prop, PropDef> = {
  fontFamily: { label: "Font", control: "font" },
  fontSize: { label: "Size", control: "length", placeholder: "1em, 17px" },
  fontWeight: {
    label: "Weight",
    control: "select",
    options: ["300", "400", "500", "600", "700", "800"].map((v) => ({ value: v, label: v })),
  },
  fontStyle: {
    label: "Style",
    control: "select",
    options: [
      { value: "normal", label: "Normal" },
      { value: "italic", label: "Italic" },
    ],
  },
  color: { label: "Text colour", control: "color" },
  background: { label: "Background", control: "color" },
  lineHeight: { label: "Line height", control: "length", placeholder: "1.6" },
  letterSpacing: { label: "Letter spacing", control: "length", placeholder: "0, 0.02em" },
  textTransform: {
    label: "Case",
    control: "select",
    options: [
      { value: "none", label: "As written" },
      { value: "uppercase", label: "UPPER" },
      { value: "lowercase", label: "lower" },
      { value: "capitalize", label: "Title" },
    ],
  },
  textAlign: {
    label: "Align",
    control: "select",
    options: [
      { value: "start", label: "Left" },
      { value: "center", label: "Centre" },
      { value: "end", label: "Right" },
      { value: "justify", label: "Justify" },
    ],
  },
  marginTop: { label: "Space above", control: "length", placeholder: "1.5em" },
  marginBottom: { label: "Space below", control: "length", placeholder: "0.75em" },
  padding: { label: "Padding", control: "length", placeholder: "0.5em 1em" },
  border: { label: "Border", control: "text", placeholder: "1px solid #ddd" },
  borderBottom: { label: "Bottom border", control: "text", placeholder: "1px solid currentColor" },
  borderLeft: { label: "Left border", control: "text", placeholder: "3px solid #0a6e55" },
  borderRadius: { label: "Corner radius", control: "length", placeholder: "6px" },
  maxWidth: { label: "Text width", control: "length", placeholder: "46rem" },
  width: { label: "Width", control: "length", placeholder: "100%, auto" },
  hyphens: {
    label: "Hyphenation",
    control: "select",
    options: [
      { value: "manual", label: "Off" },
      { value: "auto", label: "Auto" },
    ],
  },
  textDecoration: {
    label: "Decoration",
    control: "select",
    options: [
      { value: "none", label: "None" },
      { value: "underline", label: "Underline" },
    ],
  },
  headingNumbers: {
    label: "Number headings",
    control: "select",
    options: [
      { value: "off", label: "Off" },
      { value: "h2", label: "From H2 (1, 1.1)" },
      { value: "h1", label: "From H1 (1, 1.1, 1.1.1)" },
    ],
  },
};

const TEXT: Prop[] = ["fontFamily", "fontSize", "fontWeight", "fontStyle", "color", "lineHeight", "letterSpacing", "textTransform"];
const BOX: Prop[] = ["background", "padding", "border", "borderRadius"];
const SPACE: Prop[] = ["marginTop", "marginBottom"];

export interface ElementDef {
  id: string;
  label: string;
  group: "Document" | "Headings" | "Text" | "Blocks" | "Code" | "Tables" | "Media" | "Extras";
  selector: string;
  props: Prop[];
  /** Source shown in the style panel's live sample */
  sample: string;
}

const heading = (n: number): ElementDef => ({
  id: `h${n}`,
  label: `Heading ${n}`,
  group: "Headings",
  selector: `h${n}`,
  props: [...TEXT, "textAlign", ...SPACE, "borderBottom", "padding"],
  sample: `${"#".repeat(n)} Heading level ${n}`,
});

export const ELEMENTS: ElementDef[] = [
  {
    id: "document",
    label: "Page",
    group: "Document",
    selector: "",
    props: ["fontFamily", "fontSize", "lineHeight", "color", "background", "maxWidth", "textAlign", "hyphens", "headingNumbers", "letterSpacing"],
    sample: "Body text sets the tone: font, size, line height and the width of the column.",
  },
  ...[1, 2, 3, 4, 5, 6].map(heading),
  {
    id: "p",
    label: "Paragraph",
    group: "Text",
    selector: "p",
    props: [...TEXT, "textAlign", ...SPACE],
    sample: "A paragraph of ordinary text, long enough to wrap onto a second line in the preview.",
  },
  {
    id: "a",
    label: "Link",
    group: "Text",
    selector: "a",
    props: ["color", "fontWeight", "textDecoration", "background"],
    sample: "Read the [documentation](#) first.",
  },
  { id: "strong", label: "Bold", group: "Text", selector: "strong", props: ["color", "fontWeight", "background"], sample: "Some **bold** words." },
  { id: "em", label: "Italic", group: "Text", selector: "em", props: ["color", "fontStyle", "fontFamily", "background"], sample: "Some *emphasised* words." },
  {
    id: "mark",
    label: "Highlight",
    group: "Text",
    selector: "mark",
    props: ["color", "background", "padding", "borderRadius"],
    sample: "A ==highlighted== phrase.",
  },
  {
    id: "kbd",
    label: "Keyboard key",
    group: "Text",
    selector: "kbd",
    props: ["fontFamily", "fontSize", "color", ...BOX],
    sample: "Press <kbd>Ctrl</kbd> + <kbd>K</kbd>.",
  },
  {
    id: "blockquote",
    label: "Quote",
    group: "Blocks",
    selector: "blockquote",
    props: [...TEXT, ...BOX, "borderLeft", ...SPACE],
    sample: "> A quotation, set apart from the text around it.",
  },
  {
    id: "callout",
    label: "Callout",
    group: "Blocks",
    selector: ".callout",
    props: ["fontSize", "color", ...BOX, "borderLeft", ...SPACE],
    sample: "> [!TIP]\n> Callouts, alerts and admonitions share this style; each type keeps its colour.",
  },
  {
    id: "list",
    label: "List",
    group: "Blocks",
    selector: "ul, ol",
    props: ["fontSize", "color", "lineHeight", ...SPACE, "padding"],
    sample: "- First item\n- Second item\n  1. Nested\n  2. Numbered",
  },
  { id: "li", label: "List item", group: "Blocks", selector: "li", props: ["color", "marginTop", "marginBottom"], sample: "- One\n- Two" },
  { id: "hr", label: "Divider", group: "Blocks", selector: "hr", props: ["border", "marginTop", "marginBottom", "width"], sample: "Above\n\n---\n\nBelow" },
  {
    id: "code",
    label: "Inline code",
    group: "Code",
    selector: ":not(pre) > code",
    props: ["fontFamily", "fontSize", "color", ...BOX],
    sample: "Call `render()` once.",
  },
  {
    id: "pre",
    label: "Code block",
    group: "Code",
    selector: ".code-block pre",
    props: ["fontFamily", "fontSize", "lineHeight", "color", ...BOX, ...SPACE],
    sample: "```js\nconst answer = 42;\nconsole.log(answer);\n```",
  },
  {
    id: "table",
    label: "Table",
    group: "Tables",
    selector: "table",
    props: ["fontSize", "fontFamily", "color", "background", "border", "width", ...SPACE],
    sample: "| Name | Value |\n|------|------:|\n| a | 1 |\n| b | 2 |",
  },
  {
    id: "th",
    label: "Table header",
    group: "Tables",
    selector: "th",
    props: [...TEXT, "background", "padding", "border", "textAlign"],
    sample: "| Header | Header |\n|---|---|\n| cell | cell |",
  },
  {
    id: "td",
    label: "Table cell",
    group: "Tables",
    selector: "td",
    props: ["color", "background", "padding", "border", "textAlign", "fontSize"],
    sample: "| A | B |\n|---|---|\n| cell | cell |",
  },
  {
    id: "img",
    label: "Image",
    group: "Media",
    selector: "img",
    props: ["border", "borderRadius", "maxWidth", "background", "padding"],
    sample: "![A sample image](sample:image)",
  },
  {
    id: "math",
    label: "Display math",
    group: "Media",
    selector: ".math-display",
    props: ["fontSize", "color", "background", "padding", ...SPACE, "textAlign"],
    sample: "$$\nE = mc^2\n$$",
  },
  {
    id: "footnotes",
    label: "Footnotes",
    group: "Extras",
    selector: ".footnotes",
    props: ["fontSize", "color", "fontFamily", "borderBottom", "marginTop"],
    sample: "A claim.[^1]\n\n[^1]: The source.",
  },
  {
    id: "frontmatter",
    label: "Front matter",
    group: "Extras",
    selector: ".front-matter",
    props: ["fontSize", "color", "fontFamily", ...BOX, ...SPACE],
    sample: "",
  },
  {
    id: "tag",
    label: "Tag",
    group: "Extras",
    selector: ".tag",
    props: ["color", "background", "fontSize", "borderRadius", "padding"],
    sample: "Filed under #research",
  },
];

export type StyleMap = Record<string, Partial<Record<Prop, string>>>;

export interface Preset {
  id: string;
  label: string;
  styles: StyleMap;
}

export const PRESETS: Preset[] = [
  {
    id: "mdview",
    label: "mdview",
    styles: {},
  },
  {
    id: "github",
    label: "GitHub",
    styles: {
      document: { fontFamily: FONTS[4]!.value, fontSize: "16px", lineHeight: "1.5", maxWidth: "980px" },
      h1: { fontWeight: "600", fontSize: "2em", borderBottom: "1px solid var(--md-line)", padding: "0 0 0.3em" },
      h2: { fontWeight: "600", fontSize: "1.5em", borderBottom: "1px solid var(--md-line)", padding: "0 0 0.3em" },
      h3: { fontWeight: "600", fontSize: "1.25em" },
      a: { color: "var(--md-link-blue)", textDecoration: "none" },
      code: { fontSize: "85%", background: "var(--md-code-bg)", padding: "0.2em 0.4em", borderRadius: "6px" },
      pre: { fontSize: "85%", borderRadius: "6px", border: "none" },
      blockquote: { color: "var(--md-muted)", borderLeft: "0.25em solid var(--md-line-strong)", background: "transparent" },
    },
  },
  {
    id: "academic",
    label: "Academic",
    styles: {
      document: {
        fontFamily: "var(--font-serif)",
        fontSize: "19px",
        lineHeight: "1.55",
        maxWidth: "40rem",
        textAlign: "justify",
        hyphens: "auto",
        headingNumbers: "h2",
      },
      h1: { fontFamily: "var(--font-serif)", fontWeight: "600", textAlign: "center", fontSize: "1.9em" },
      h2: { fontFamily: "var(--font-serif)", fontWeight: "600", fontSize: "1.35em" },
      h3: { fontFamily: "var(--font-serif)", fontWeight: "600", fontStyle: "italic", fontSize: "1.1em" },
      h4: { fontFamily: "var(--font-serif)", fontStyle: "italic" },
      blockquote: { fontStyle: "italic", borderLeft: "none", padding: "0 2em", background: "transparent" },
      table: { fontSize: "0.9em" },
      th: { background: "transparent", border: "none", borderBottom: "1px solid var(--md-ink)" } as Partial<Record<Prop, string>>,
      td: { border: "none" },
      footnotes: { fontSize: "0.85em" },
    },
  },
  {
    id: "book",
    label: "Book",
    styles: {
      document: { fontFamily: FONTS[7]!.value, fontSize: "20px", lineHeight: "1.65", maxWidth: "34rem", textAlign: "justify", hyphens: "auto" },
      h1: { fontFamily: FONTS[7]!.value, fontWeight: "400", textAlign: "center", fontSize: "2.2em", letterSpacing: "0.02em", marginBottom: "1.5em" },
      h2: { fontFamily: FONTS[7]!.value, fontWeight: "400", textAlign: "center", textTransform: "uppercase", letterSpacing: "0.12em", fontSize: "1em" },
      h3: { fontFamily: FONTS[7]!.value, fontStyle: "italic", fontWeight: "400" },
      p: { marginTop: "0", marginBottom: "0.6em" },
      hr: { width: "30%" },
    },
  },
  {
    id: "compact",
    label: "Compact",
    styles: {
      document: { fontSize: "14px", lineHeight: "1.45", maxWidth: "none" },
      h1: { fontSize: "1.6em", marginTop: "1em" },
      h2: { fontSize: "1.3em", marginTop: "1em" },
      h3: { fontSize: "1.1em", marginTop: "0.9em" },
      p: { marginBottom: "0.5em" },
      pre: { fontSize: "12.5px" },
    },
  },
  {
    id: "typewriter",
    label: "Typewriter",
    styles: {
      document: { fontFamily: "var(--font-mono)", fontSize: "15px", lineHeight: "1.7", maxWidth: "44rem" },
      h1: { fontFamily: "var(--font-mono)", fontSize: "1.4em", textTransform: "uppercase", letterSpacing: "0.05em" },
      h2: { fontFamily: "var(--font-mono)", fontSize: "1.2em" },
      h3: { fontFamily: "var(--font-mono)", fontSize: "1em" },
      a: { textDecoration: "underline" },
    },
  },
];

export function kebab(s: string): string {
  return s.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
}

/** Merge a preset with overrides; an empty string in overrides means "use the preset" */
export function mergeStyles(base: StyleMap, over: StyleMap): StyleMap {
  const out: StyleMap = {};
  for (const id of new Set([...Object.keys(base), ...Object.keys(over)])) {
    const merged = { ...base[id] };
    for (const [k, v] of Object.entries(over[id] ?? {})) if (v) merged[k as Prop] = v;
    out[id] = merged;
  }
  return out;
}

// Functions a style value may call. Everything here only computes a colour or
// a length; anything else (url(), image-set(), cross-fade(), element(), paint()
// and whatever CSS adds next) is refused, because an allowlist cannot miss a
// function that makes the browser fetch something.
const SAFE_FUNCTIONS = new Set(["var", "rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch", "color-mix", "calc", "min", "max", "clamp"]);

/** Values may not break out of the declaration or load anything */
export function safeValue(v: string): string | null {
  const s = v.trim();
  if (!s || s.length > 200) return null;
  // Style files can be imported from anywhere, so a value must not be able to
  // make the browser fetch something (a tracking pixel, also copied into
  // exported HTML) or break out of its declaration. Backslashes are refused
  // because CSS escapes (\75 rl) would spell a blocked name past the checks.
  if (/[;{}<>\\@]|\/\*/.test(s)) return null;
  // every "(" must belong to an allowed function name written right before
  // it; a bare "(" is only grouping inside calc() (CSS never treats a name
  // followed by a space and "(" as a function call)
  for (let i = s.indexOf("("); i >= 0; i = s.indexOf("(", i + 1)) {
    const name = /([\w-]*)$/.exec(s.slice(0, i))![1]!.toLowerCase();
    if (name && !SAFE_FUNCTIONS.has(name)) return null;
  }
  // a quoted string holding "//" could be a URL some property resolves
  if (/["']/.test(s) && s.includes("//")) return null;
  return s;
}

const NUMBERING = {
  h2: `{scope} { counter-reset: md-h2; }
{scope} h2 { counter-reset: md-h3; counter-increment: md-h2; }
{scope} h3 { counter-reset: md-h4; counter-increment: md-h3; }
{scope} h4 { counter-increment: md-h4; }
{scope} h2::before { content: counter(md-h2) ".\\2002"; }
{scope} h3::before { content: counter(md-h2) "." counter(md-h3) "\\2002"; }
{scope} h4::before { content: counter(md-h2) "." counter(md-h3) "." counter(md-h4) "\\2002"; }`,
  h1: `{scope} { counter-reset: md-h1; }
{scope} h1 { counter-reset: md-h2; counter-increment: md-h1; }
{scope} h2 { counter-reset: md-h3; counter-increment: md-h2; }
{scope} h3 { counter-increment: md-h3; }
{scope} h1::before { content: counter(md-h1) ".\\2002"; }
{scope} h2::before { content: counter(md-h1) "." counter(md-h2) "\\2002"; }
{scope} h3::before { content: counter(md-h1) "." counter(md-h2) "." counter(md-h3) "\\2002"; }`,
};

/** Compile styles to CSS under `scope` (".md-doc") */
export function compileStyles(styles: StyleMap, scope = ".md-doc"): string {
  const rules: string[] = [];
  for (const el of ELEMENTS) {
    const s = styles[el.id];
    if (!s) continue;
    const decls: string[] = [];
    for (const [prop, raw] of Object.entries(s) as [Prop, string][]) {
      if (prop === "headingNumbers") continue;
      const v = raw == null ? null : safeValue(raw);
      if (v == null || !PROPS[prop]) continue;
      if (el.id === "document" && prop === "maxWidth") {
        decls.push(`--md-measure: ${v}`);
        continue;
      }
      decls.push(`${PROPS[prop].css ?? kebab(prop)}: ${v}`);
    }
    if (decls.length) {
      const sel = el.selector
        ? el.selector
            .split(",")
            .map((x) => `${scope} ${x.trim()}`)
            .join(", ")
        : scope;
      rules.push(`${sel} { ${decls.join("; ")}; }`);
    }
  }
  const num = styles.document?.headingNumbers;
  if (num === "h1" || num === "h2") rules.push(NUMBERING[num].replaceAll("{scope}", scope));
  return rules.join("\n");
}

export function presetById(id: string): Preset {
  return PRESETS.find((p) => p.id === id) ?? PRESETS[0]!;
}

/** Validate an imported style file */
export function parseStyleFile(json: string): { preset: string; overrides: StyleMap } {
  let data: { preset?: unknown; overrides?: unknown; mdview?: unknown };
  try {
    data = JSON.parse(json);
  } catch {
    // the raw parser message ("Unexpected token…") means nothing to a reader
    throw new Error("That file is not a valid mdview style file (it is not JSON)");
  }
  if (!data || typeof data !== "object" || data.mdview !== "styles") throw new Error("Not an mdview style file");
  const preset = typeof data.preset === "string" ? presetById(data.preset).id : "mdview";
  const overrides: StyleMap = {};
  const known = new Set(ELEMENTS.map((e) => e.id));
  if (data.overrides && typeof data.overrides === "object") {
    for (const [id, props] of Object.entries(data.overrides as Record<string, unknown>)) {
      if (!known.has(id) || !props || typeof props !== "object") continue;
      const clean: Partial<Record<Prop, string>> = {};
      for (const [p, v] of Object.entries(props as Record<string, unknown>)) {
        if (p in PROPS && typeof v === "string" && (v === "" || safeValue(v) !== null)) clean[p as Prop] = v;
      }
      overrides[id] = clean;
    }
  }
  return { preset, overrides };
}

export function styleFile(preset: string, overrides: StyleMap): string {
  return JSON.stringify({ mdview: "styles", version: 1, preset, overrides }, null, 2);
}
