// Markdown source -> sanitised HTML plus what the viewer needs to know about it.
import DOMPurify from "dompurify";
import { splitFrontMatter, titleOf, type FrontMatter } from "./frontmatter";
import { parserFor, type FeatureSet } from "./parser";
import { stripObsidianComments, type Heading } from "./plugins";

export interface Rendered {
  html: string;
  headings: Heading[];
  frontMatter: FrontMatter | null;
  title: string | undefined;
  words: number;
  hasMath: boolean;
  hasMermaid: boolean;
  hasCode: boolean;
}

interface Env {
  lineOffset: number;
  /** The body before %% comments were stripped, for task-line fingerprints */
  rawBody?: string;
  headings?: Heading[];
  hasMath?: boolean;
  hasMermaid?: boolean;
  hasCode?: boolean;
}

export function renderMarkdown(src: string, features: FeatureSet, purify: typeof DOMPurify = DOMPurify): Rendered {
  const { frontMatter, body, lineOffset } = splitFrontMatter(src);
  const text = features.comments ? stripObsidianComments(body, { math: features.math, mathBrackets: features.mathBrackets }) : body;
  const env: Env = { lineOffset, rawBody: body };
  const raw = parserFor(features).render(text, env as unknown as Record<string, unknown>);
  const headings = env.headings ?? [];
  const h1 = headings.find((h) => h.level === 1)?.text;
  return {
    html: sanitize(raw, purify),
    headings,
    frontMatter,
    title: titleOf(frontMatter) ?? h1,
    words: (text.match(/[\p{L}\p{N}]+/gu) ?? []).length,
    hasMath: !!env.hasMath,
    hasMermaid: !!env.hasMermaid,
    hasCode: !!env.hasCode,
  };
}

// ---------------------------------------------------------------- sanitise ---

/** CSS functions a style attribute may use: colours, sizes and gradients, none of which can load anything */
const CSS_FUNCS = new Set([
  "rgb",
  "rgba",
  "hsl",
  "hsla",
  "hwb",
  "lab",
  "lch",
  "oklab",
  "oklch",
  "color",
  "color-mix",
  "var",
  "calc",
  "min",
  "max",
  "clamp",
  "linear-gradient",
  "radial-gradient",
  "conic-gradient",
  "repeating-linear-gradient",
  "repeating-radial-gradient",
  "repeating-conic-gradient",
]);

/**
 * A style attribute with only what cannot load resources or escape the
 * document: no escapes or comments (they hide keywords from any check), no
 * functions outside CSS_FUNCS (url, image-set, expression), no positioning
 * out of flow, no z-index. Declarations are read by the browser's own CSS
 * parser, so the check sees what the page would apply. Empty when nothing is left.
 */
export function cleanStyle(value: string, doc: Document): string {
  if (/[\\<]|\/\*/.test(value)) return "";
  for (const m of value.matchAll(/([\w-]*)\s*\(/g)) if (!CSS_FUNCS.has(m[1]!.toLowerCase())) return "";
  const probe = doc.createElement("div").style;
  if (!probe) return "";
  probe.cssText = value;
  const drop: string[] = [];
  for (let i = 0; i < probe.length; i++) {
    const prop = probe.item(i);
    const v = probe.getPropertyValue(prop);
    if (/^(?:z-index|behavior|-moz-binding)$/i.test(prop)) drop.push(prop);
    else if (prop === "position" && !/^(?:static|relative)$/i.test(v.trim())) drop.push(prop);
    else if (/url\s*\(|image-set|expression|\\/i.test(v)) drop.push(prop);
  }
  for (const prop of drop) probe.removeProperty(prop);
  return probe.cssText.replace(/;\s*$/, "");
}

/**
 * Classes the renderer itself emits. Anything else a document names (in raw
 * HTML or `{.class}` attributes) gets a `user-` prefix, so it can never pick up
 * one of the app's own utility classes (`fixed inset-0 z-50` over the app).
 * Not `md-`: the app styles `md-doc`, `md-body` and others itself.
 */
const OWN_CLASS =
  /^(?:callout(?:-[\w-]+)?|code-block|code-title|fenced-div|language-[^\s]+|math(?:-inline|-display)?|mermaid-(?:block|src)|table-wrap|table-more|tag|wikiembed|wikilink|footnotes?(?:-[\w-]+)?|task-list-[\w-]+|contains-task-list|spoiler)$/;

export function cleanClass(value: string): string {
  return value
    .split(/\s+/)
    .filter(Boolean)
    .map((c) => (OWN_CLASS.test(c) ? c : `user-${c}`))
    .join(" ");
}

/** Elements whose id or name becomes a property of `document` (DOM clobbering) */
const NAMED_PROPS = new Set(["img", "form", "embed", "object", "iframe"]);
const FORM_CONTROLS = new Set(["input", "button", "select", "textarea", "fieldset", "output", "object"]);
const SVG_NS = "http://www.w3.org/2000/svg";
const PRESENTATION = /^(?:fill|stroke|filter|mask|clip-path|marker(?:-start|-mid|-end)?|cursor)$/i;

/** Class filtering applies to documents shown in the app, not to standalone exports */
let filterClasses = true;

let hooked = new WeakSet<object>();

function installHooks(purify: typeof DOMPurify): void {
  if (hooked.has(purify)) return;
  hooked.add(purify);
  purify.addHook("uponSanitizeAttribute", (node, data) => {
    const name = data.attrName;
    const tag = node.nodeName.toLowerCase();
    if (name === "style") {
      const kept = cleanStyle(data.attrValue, node.ownerDocument);
      if (kept) data.attrValue = kept;
      else data.keepAttr = false;
      return;
    }
    if (name === "class") {
      if (filterClasses) data.attrValue = cleanClass(data.attrValue);
      return;
    }
    // SANITIZE_DOM is off so headings can be called "title" or "links"; the
    // elements that really create document properties are still checked
    if (name === "id" || name === "name") {
      if (name === "name" && FORM_CONTROLS.has(tag)) {
        data.keepAttr = false;
        return;
      }
      if (NAMED_PROPS.has(tag)) {
        const doc = node.ownerDocument;
        const v = data.attrValue;
        if (v in doc || v in doc.createElement("form")) data.keepAttr = false;
      }
      return;
    }
    // SVG references (use, image, filters) and presentation attributes like
    // fill="url(…)" would fetch from other sites; only same-document refs stay.
    // Plain text attributes (alt, title) may mention url() harmlessly.
    if ((node.namespaceURI === SVG_NS || PRESENTATION.test(name)) && /url\s*\(\s*['"]?\s*(?!#)/i.test(data.attrValue)) {
      data.keepAttr = false;
      return;
    }
    if ((name === "href" || name === "xlink:href") && node.namespaceURI === SVG_NS && tag !== "a" && !data.attrValue.trim().startsWith("#")) {
      data.keepAttr = false;
    }
  });
  purify.addHook("afterSanitizeAttributes", (node) => {
    // the only form control a document may contain is a task-list checkbox
    if (node.tagName === "INPUT" && node.getAttribute("type") !== "checkbox") node.remove();
  });
}

const CONFIG = {
  // documents may not script, frame, submit or restyle the page, nor load
  // media from other sites behind the remote-images setting
  FORBID_TAGS: [
    "style",
    "form",
    "button",
    "select",
    "textarea",
    "iframe",
    "frame",
    "frameset",
    "object",
    "embed",
    "link",
    "meta",
    "base",
    "template",
    "dialog",
    "noscript",
    "video",
    "audio",
    "source",
    "track",
    "picture",
    "image",
    "feimage",
    "feImage",
  ],
  // popover and invoker attributes would let a document open or toggle
  // elements outside itself, layered over the app
  FORBID_ATTR: [
    "formaction",
    "action",
    "autofocus",
    "srcset",
    "poster",
    "background",
    "ping",
    "lowsrc",
    "dynsrc",
    "popover",
    "popovertarget",
    "popovertargetaction",
    "command",
    "commandfor",
    "interestfor",
  ],
  // only the data attributes the renderer emits: the click handlers trust the
  // ones resolveLinks sets afterwards (data-internal, data-download, …)
  ALLOW_DATA_ATTR: false,
  ADD_ATTR: [
    "data-line",
    "data-task-line",
    "data-task-key",
    "data-lang",
    "data-callout",
    "data-wikilink",
    "data-wikiembed",
    "data-wikiembed-note",
    "open",
    "dir",
  ],
  ALLOW_UNKNOWN_PROTOCOLS: false,
  // DOMPurify would drop every id that matches a document property, so
  // headings named Title, Links or Images lost their anchors; the hook above
  // keeps the protection for the elements where clobbering is possible
  SANITIZE_DOM: false,
};

export function sanitize(html: string, purify: typeof DOMPurify = DOMPurify): string {
  // Prerendering (no DOM) only ever renders the site's own pages (the guide);
  // visitors' documents are rendered in their browser, where DOMPurify runs
  if (typeof purify.sanitize !== "function") return typeof window === "undefined" ? html : "";
  installHooks(purify);
  return purify.sanitize(html, CONFIG) as unknown as string;
}

/** For standalone exports: also keeps <style> elements, which Mermaid's SVG output carries */
export function sanitizeForExport(html: string, purify: typeof DOMPurify = DOMPurify): string {
  installHooks(purify);
  // an export has no app styles to borrow, and its classes (KaTeX, highlight.js,
  // Mermaid) were added after the document was sanitised once already
  filterClasses = false;
  try {
    return purify.sanitize(html, { ...CONFIG, FORBID_TAGS: CONFIG.FORBID_TAGS.filter((t) => t !== "style") }) as unknown as string;
  } finally {
    filterClasses = true;
  }
}

/**
 * The XML prolog in front of the root element: BOM, <?xml …?>, comments and a
 * DOCTYPE, including an internal subset ("[ <!ENTITY …> ]", as Adobe
 * Illustrator writes). DOMPurify parses as HTML, where the subset's closing
 * "]>" became text and the result no longer started with <svg>.
 */
const PROLOG_PART = /^(?:\s+|\uFEFF|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE(?:[^[>]|\[[\s\S]*?\])*>)/i;

function stripProlog(svg: string): string {
  let s = svg;
  for (let m = PROLOG_PART.exec(s); m && m[0]; m = PROLOG_PART.exec(s)) s = s.slice(m[0].length);
  return s;
}

/** CSS in an SVG that could fetch anything: url() to other than "#id", @import, escapes that hide either */
const SVG_BAD_CSS = /@import|\\|url\s*\((?!\s*['"]?\s*#)|image-set\s*\(|expression\s*\(/i;

/**
 * SVG files are sanitised before they get a blob URL, so opening one cannot run
 * script or reach the network, even when the blob is opened as its own document
 * (Cmd-click), where <img>'s no-external-resources rule does not apply. This is
 * only ever the display copy: the workspace keeps the original bytes for
 * download and export. Entities declared in a stripped DOCTYPE are not expanded
 * (expansion is what entity bombs abuse); outside Illustrator's metadata
 * namespaces they are rare and do not affect rendering.
 */
export function sanitizeSvg(svg: string, purify: typeof DOMPurify = DOMPurify): string {
  // HTML parsing, not application/xhtml+xml: DOMPurify's XHTML mode drops camelCase SVG names (viewBox, linearGradient)
  const body = purify.sanitize(stripProlog(svg), {
    USE_PROFILES: { svg: true, svgFilters: true },
    // <image>/<feImage> load other files; <use> is allowed below only for "#id" references
    FORBID_TAGS: ["foreignObject", "script", "image", "feImage"],
    ADD_TAGS: ["use"],
    WHOLE_DOCUMENT: false,
    RETURN_DOM: true,
  }) as unknown as HTMLElement;
  for (const el of Array.from(body.querySelectorAll("*"))) {
    if (el.localName === "style") {
      // <style> stays (class-based fills are common) unless it could fetch something
      if (SVG_BAD_CSS.test(el.textContent ?? "")) el.remove();
      continue;
    }
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const v = attr.value;
      // every link (href, xlink:href, and the like) may only point inside this document
      if ((name === "href" || name.endsWith(":href")) && !v.trim().startsWith("#")) el.removeAttribute(attr.name);
      // style="…" and presentation attributes (fill, filter, mask, clip-path, cursor…) with url(…) elsewhere
      else if (SVG_BAD_CSS.test(v)) el.removeAttribute(attr.name);
    }
    if (el.localName === "use" && !el.hasAttribute("href") && !el.hasAttribute("xlink:href")) el.remove();
  }
  // Only the root <svg> is kept: any stray text in front of it (a prolog the
  // stripping missed, or the "]>" an older version stored) makes XML reject the file
  const svgEl = Array.from(body.children).find((c) => c.localName === "svg");
  if (!svgEl) return "";
  // the HTML serialiser writes U+00A0 as &nbsp;, which an image/svg+xml (XML) document rejects
  return svgEl.outerHTML.replace(/&nbsp;/g, "&#160;");
}

/** For tests: forget installed hooks (a new jsdom window gets a new instance anyway) */
export function _resetHooks(): void {
  hooked = new WeakSet();
}
