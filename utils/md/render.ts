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
  headings?: Heading[];
  hasMath?: boolean;
  hasMermaid?: boolean;
  hasCode?: boolean;
}

export function renderMarkdown(src: string, features: FeatureSet, purify: typeof DOMPurify = DOMPurify): Rendered {
  const { frontMatter, body, lineOffset } = splitFrontMatter(src);
  const text = features.comments ? stripObsidianComments(body) : body;
  const env: Env = { lineOffset };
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

/** CSS that could load resources, escape the document or overlay the app */
const BAD_CSS = /url\s*\(|expression\s*\(|@import|behavior\s*:|-moz-binding|position\s*:\s*(fixed|sticky|absolute)|z-index/i;

let hooked = new WeakSet<object>();

function installHooks(purify: typeof DOMPurify): void {
  if (hooked.has(purify)) return;
  hooked.add(purify);
  purify.addHook("uponSanitizeAttribute", (_node, data) => {
    if (data.attrName === "style") {
      const kept = data.attrValue
        .split(";")
        .filter((decl) => decl.trim() && !BAD_CSS.test(decl))
        .join(";");
      if (kept) data.attrValue = kept;
      else data.keepAttr = false;
    }
  });
  purify.addHook("afterSanitizeAttributes", (node) => {
    // the only form control a document may contain is a task-list checkbox
    if (node.tagName === "INPUT" && node.getAttribute("type") !== "checkbox") node.remove();
  });
}

const CONFIG = {
  // documents may not script, frame, submit or restyle the page
  FORBID_TAGS: ["style", "form", "button", "select", "textarea", "iframe", "frame", "frameset", "object", "embed", "link", "meta", "base", "template", "dialog", "noscript"],
  FORBID_ATTR: ["formaction", "action", "autofocus", "srcset"],
  ADD_ATTR: ["data-line", "data-lang", "data-callout", "data-wikilink", "data-wikiembed", "data-wikiembed-note", "open"],
  ALLOW_DATA_ATTR: true,
  ALLOW_UNKNOWN_PROTOCOLS: false,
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
  return purify.sanitize(html, { ...CONFIG, FORBID_TAGS: CONFIG.FORBID_TAGS.filter((t) => t !== "style") }) as unknown as string;
}

/** SVG files are sanitised before they get a blob URL, so opening one cannot run script */
export function sanitizeSvg(svg: string, purify: typeof DOMPurify = DOMPurify): string {
  return purify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, FORBID_TAGS: ["foreignObject", "script"], WHOLE_DOCUMENT: false }) as unknown as string;
}

/** For tests: forget installed hooks (a new jsdom window gets a new instance anyway) */
export function _resetHooks(): void {
  hooked = new WeakSet();
}
