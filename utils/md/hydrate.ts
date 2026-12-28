// Browser-only enhancement of a rendered document. Each heavy library (KaTeX,
// highlight.js, Mermaid) is loaded on first use, so a plain document costs
// nothing extra.
import DOMPurify from "dompurify";
import { escapeHtml } from "./plugins";

type Katex = typeof import("katex").default;
type Hljs = typeof import("highlight.js").default;
type Mermaid = typeof import("mermaid").default;

let katexP: Promise<Katex> | null = null;
let hljsP: Promise<Hljs> | null = null;
let mermaidP: Promise<Mermaid> | null = null;

export function loadKatex(): Promise<Katex> {
  katexP ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(([m]) => m.default);
  return katexP;
}

function loadHljs(): Promise<Hljs> {
  hljsP ??= import("highlight.js/lib/common").then((m) => m.default);
  return hljsP;
}

function loadMermaid(): Promise<Mermaid> {
  mermaidP ??= import("mermaid").then((m) => m.default);
  return mermaidP;
}

export const KATEX_OPTIONS = { throwOnError: false, trust: false, strict: "ignore" as const, maxExpand: 1000, maxSize: 50 };

/** Returns true once the work is no longer wanted (a newer render started) */
export type ShouldStop = () => boolean;

/** A macrotask without setTimeout's 4 ms clamp after nested calls */
function yieldToEventLoop(): Promise<void> {
  if (typeof MessageChannel === "undefined") return new Promise((r) => setTimeout(r, 0));
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      resolve();
    };
    ch.port2.postMessage(null);
  });
}

/**
 * Runs `work` over `items` in slices (at most `maxItems` or `maxMs` each),
 * yielding to the event loop between slices so a long document stays
 * responsive. Returns false if `shouldStop` cut it short.
 */
export async function inChunks<T>(items: T[], work: (item: T) => void, shouldStop: ShouldStop = () => false, maxItems = 150, maxMs = 12): Promise<boolean> {
  let i = 0;
  while (i < items.length) {
    if (shouldStop()) return false;
    const start = performance.now();
    const end = Math.min(items.length, i + maxItems);
    for (; i < end; i++) {
      work(items[i]!);
      if (performance.now() - start > maxMs) {
        i++;
        break;
      }
    }
    if (i < items.length) await yieldToEventLoop();
  }
  return !shouldStop();
}

export async function hydrateMath(root: HTMLElement, shouldStop?: ShouldStop): Promise<void> {
  const nodes = Array.from(root.querySelectorAll<HTMLElement>(".math:not(.katex-done)"));
  if (nodes.length === 0) return;
  const katex = await loadKatex();
  if (shouldStop?.()) return;
  await inChunks(
    nodes,
    (el) => {
      const tex = el.getAttribute("data-tex") ?? el.textContent ?? "";
      el.setAttribute("data-tex", tex);
      const displayMode = el.classList.contains("math-display");
      try {
        katex.render(tex, el, { ...KATEX_OPTIONS, displayMode });
      } catch (e) {
        el.classList.add("math-error");
        el.title = (e as Error).message;
      }
      el.classList.add("katex-done");
    },
    shouldStop,
  );
}

const LANG_ALIASES: Record<string, string> = {
  sh: "bash",
  shell: "bash",
  zsh: "bash",
  console: "bash",
  yml: "yaml",
  js: "javascript",
  ts: "typescript",
  py: "python",
  rb: "ruby",
  rs: "rust",
  kt: "kotlin",
  "c++": "cpp",
  "c#": "csharp",
  cs: "csharp",
  html: "xml",
  vue: "xml",
  svelte: "xml",
  jsonc: "json",
  json5: "json",
  md: "markdown",
  tex: "latex",
  ps1: "powershell",
  golang: "go",
  dockerfile: "dockerfile",
  toml: "ini",
  tsx: "typescript",
  jsx: "javascript",
};

export async function hydrateCode(root: HTMLElement, shouldStop?: ShouldStop): Promise<void> {
  const blocks = Array.from(root.querySelectorAll<HTMLElement>(".code-block:not(.hl-done)"));
  if (blocks.length === 0) return;
  for (const b of blocks) addCopyButton(b);
  const withLang = blocks.filter((b) => b.dataset.lang);
  if (withLang.length === 0) {
    blocks.forEach((b) => b.classList.add("hl-done"));
    return;
  }
  const hljs = await loadHljs();
  if (shouldStop?.()) return;
  await inChunks(
    blocks,
    (b) => {
      b.classList.add("hl-done");
      const lang = b.dataset.lang;
      const code = b.querySelector("code");
      if (!lang || !code) return;
      const name = hljs.getLanguage(lang) ? lang : LANG_ALIASES[lang];
      if (!name || !hljs.getLanguage(name)) return;
      // highlight.js escapes its input; its output contains only spans with classes
      code.innerHTML = hljs.highlight(code.textContent ?? "", { language: name, ignoreIllegals: true }).value;
      code.classList.add("hljs");
    },
    shouldStop,
    40,
  );
}

function addCopyButton(block: HTMLElement) {
  if (block.querySelector(".copy-btn")) return;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "copy-btn";
  btn.textContent = "Copy";
  btn.addEventListener("click", async () => {
    const text = block.querySelector("code")?.textContent ?? "";
    try {
      await navigator.clipboard.writeText(text);
      btn.textContent = "Copied";
    } catch {
      btn.textContent = "Press ⌘C";
    }
    setTimeout(() => (btn.textContent = "Copy"), 1400);
  });
  block.appendChild(btn);
}

let mermaidSeq = 0;
let mermaidTheme = "";
/** Mermaid's theme is global: renders in different themes must not interleave */
let mermaidLock: Promise<unknown> = Promise.resolve();
function locked<T>(fn: () => Promise<T>): Promise<T> {
  const run = mermaidLock.then(fn, fn);
  mermaidLock = run.catch(() => undefined);
  return run;
}

async function mermaidIn(theme: "dark" | "default"): Promise<Mermaid> {
  const mermaid = await loadMermaid();
  if (theme !== mermaidTheme) {
    // strict: no click handlers or scripts in labels; mermaid sanitises its own output
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme, fontFamily: "inherit" });
    mermaidTheme = theme;
  }
  return mermaid;
}

const SAFE_DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp);/i;
const OFFSITE_URL = /url\(\s*['"]?\s*(?!#)[^)]*\)/gi;

/**
 * Mermaid's SVG, made safe to show: parsed in a document without a browsing
 * context (nothing loads there), then stripped of references to other sites
 * (image nodes, `fill:url(…)`) unless remote images are allowed, and with
 * links opening in a new tab instead of navigating the app away. Returns
 * markup that can be inserted as is.
 */
/** CSS with escapes decoded (`u\\72l(` is `url(`), so checks see what the browser would */
function decodeCss(css: string): string {
  return css.replace(/\\(?:([0-9a-f]{1,6})[ \t\n]?|([\s\S]))/gi, (_m, hex: string | undefined, ch: string | undefined) =>
    hex ? String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff) || 0xfffd) : (ch ?? ""),
  );
}

/** CSS that could load from elsewhere: url() other than url(#id), image-set, @import, expression */
function cssLoads(css: string): boolean {
  const d = decodeCss(css).replace(/\/\*[\s\S]*?\*\//g, "");
  return /url\s*\(\s*['"]?\s*(?!#)|image-set|@import|expression\s*\(/i.test(d);
}

const ANIMATION = new Set(["set", "animate", "animatetransform", "animatemotion", "animatecolor"]);

let svgPurify: ReturnType<typeof DOMPurify> | null = null;

/**
 * A DOMPurify instance of its own for diagram SVG: the document sanitiser's
 * hooks (class prefixing, style rules) would break Mermaid's styling
 */
function mermaidPurifier(): ReturnType<typeof DOMPurify> {
  if (svgPurify) return svgPurify;
  const p = DOMPurify(window);
  p.addHook("uponSanitizeElement", (node, data) => {
    const el = node as Element;
    const tag = data.tagName;
    // SMIL can set href to a remote URL after sanitising
    if (ANIMATION.has(tag) && /href/i.test(el.getAttribute?.("attributeName") ?? "")) el.remove();
    else if (tag === "style" && cssLoads(el.textContent ?? "")) el.textContent = "";
  });
  p.addHook("uponSanitizeAttribute", (node, data) => {
    const name = data.attrName;
    if (name.startsWith("on")) data.keepAttr = false;
    else if (name === "style" ? cssLoads(data.attrValue) : /url\s*\(/i.test(decodeCss(data.attrValue)) && cssLoads(data.attrValue)) data.keepAttr = false;
    else if (name === "attributename" && /href/i.test(data.attrValue) && ANIMATION.has(node.nodeName.toLowerCase())) data.keepAttr = false;
  });
  svgPurify = p;
  return p;
}

const SVG_CONFIG = {
  USE_PROFILES: { svg: true, svgFilters: true, html: true },
  // htmlLabels put labels in foreignObject as plain HTML text
  ADD_TAGS: ["foreignobject"],
  FORBID_TAGS: [
    "img",
    "iframe",
    "frame",
    "object",
    "embed",
    "video",
    "audio",
    "source",
    "track",
    "picture",
    "form",
    "input",
    "button",
    "textarea",
    "select",
    "link",
    "meta",
    "base",
    "script",
    "noscript",
    "template",
    "dialog",
    "feimage",
    "feImage",
  ],
  FORBID_ATTR: [
    "srcset",
    "poster",
    "data",
    "background",
    "ping",
    "srcdoc",
    "formaction",
    "action",
    "popover",
    "popovertarget",
    "command",
    "commandfor",
    "interestfor",
  ],
};

/** What a diagram label (htmlLabels) may contain: text formatting only, nothing that loads or switches namespace */
const LABEL_CONFIG = {
  ALLOWED_TAGS: ["div", "span", "p", "br", "b", "strong", "i", "em", "u", "s", "del", "ins", "sub", "sup", "code", "small", "mark"],
  ALLOWED_ATTR: ["class", "style"],
};

export function cleanMermaidSvg(svg: string, remoteImages: boolean): string {
  const purify = mermaidPurifier();
  const doc = document.implementation.createHTMLDocument("");
  // DOMPurify drops all HTML inside <foreignObject>, where Mermaid's HTML
  // labels live; each label is sanitised on its own as plain formatted text
  const pre = doc.createElement("div");
  pre.innerHTML = svg;
  const labels: string[] = [];
  for (const fo of Array.from(pre.getElementsByTagName("foreignObject"))) {
    fo.setAttribute("data-label", String(labels.length));
    labels.push(purify.sanitize(fo.innerHTML, LABEL_CONFIG) as unknown as string);
    fo.replaceChildren();
  }
  // then a real sanitiser over the SVG: Mermaid's output is not trusted to stay harmless
  const purified = purify.sanitize(pre.innerHTML, SVG_CONFIG) as unknown as string;
  const box = doc.createElement("div");
  box.innerHTML = purified;
  for (const fo of Array.from(box.getElementsByTagName("foreignObject"))) {
    const label = labels[Number(fo.getAttribute("data-label"))];
    fo.removeAttribute("data-label");
    if (label) fo.innerHTML = label;
  }
  for (const el of Array.from(box.querySelectorAll<Element>("*"))) {
    const tag = el.localName.toLowerCase();
    for (const name of ["href", "xlink:href", "src"]) {
      const v = el.getAttribute(name);
      if (v == null) continue;
      const value = v.trim();
      if (tag === "a") {
        if (/^https?:/i.test(value)) {
          el.setAttribute("target", "_blank");
          el.setAttribute("rel", "noopener noreferrer");
        } else if (!value.startsWith("#")) el.removeAttribute(name);
        continue;
      }
      const remote = /^(?:https?:)?\/\//i.test(value);
      if (value.startsWith("#") || SAFE_DATA_IMAGE.test(value) || (remote && remoteImages && (tag === "image" || tag === "img"))) continue;
      el.removeAttribute(name);
    }
    const style = el.getAttribute("style");
    if (style && OFFSITE_URL.test(style)) el.setAttribute("style", style.replace(OFFSITE_URL, "none"));
    OFFSITE_URL.lastIndex = 0;
    if (tag === "style" && el.textContent) el.textContent = el.textContent.replace(OFFSITE_URL, "none");
  }
  return box.innerHTML;
}

export function hydrateMermaid(root: HTMLElement, dark: boolean, remoteImages = false): Promise<void> {
  const blocks = Array.from(root.querySelectorAll<HTMLElement>(".mermaid-block:not(.mm-done)"));
  if (blocks.length === 0) return Promise.resolve();
  return locked(async () => {
    const mermaid = await mermaidIn(dark ? "dark" : "default");
    for (const b of blocks) {
      b.classList.add("mm-done");
      const pre = b.querySelector(".mermaid-src");
      const src = b.getAttribute("data-src") ?? pre?.textContent ?? "";
      b.setAttribute("data-src", src);
      try {
        const { svg } = await mermaid.render(`mdview-mm-${++mermaidSeq}`, src);
        b.innerHTML = cleanMermaidSvg(svg, remoteImages);
        b.setAttribute("data-theme", dark ? "dark" : "light");
      } catch (e) {
        b.innerHTML = `<div class="callout callout-caution"><div class="callout-title"><span class="callout-icon"></span><span class="callout-label">Diagram error</span></div><div class="callout-body"><p>${escapeHtml(String((e as Error).message ?? e).split("\n")[0]!)}</p><pre class="mermaid-src">${escapeHtml(src)}</pre></div></div>`;
        document.getElementById(`dmdview-mm-${mermaidSeq}`)?.remove();
      }
    }
  });
}

/** Light renders of diagrams by source, for printing from the dark theme */
const lightSvg = new Map<string, string>();

/**
 * Renders a light copy of each dark diagram ahead of time: beforeprint is
 * synchronous, so there is no time to render once printing starts
 */
export function prepareLightMermaid(root: HTMLElement, shouldStop: ShouldStop = () => false, remoteImages = false): Promise<void> {
  const key = (src: string) => `${remoteImages ? 1 : 0}${src}`;
  const srcs = Array.from(root.querySelectorAll<HTMLElement>(".mermaid-block[data-theme=dark]"))
    .map((b) => b.getAttribute("data-src") ?? "")
    .filter((src) => src && !lightSvg.has(key(src)));
  if (srcs.length === 0) return Promise.resolve();
  return locked(async () => {
    const mermaid = await mermaidIn("default");
    for (const src of srcs) {
      if (shouldStop()) return;
      try {
        const { svg } = await mermaid.render(`mdview-mm-${++mermaidSeq}`, src);
        // cleaned before caching: the copy is inserted as is when printing starts
        lightSvg.set(key(src), cleanMermaidSvg(svg, remoteImages));
      } catch {
        document.getElementById(`dmdview-mm-${mermaidSeq}`)?.remove();
      }
    }
    if (lightSvg.size > 200) lightSvg.delete(lightSvg.keys().next().value!);
  });
}

const darkCopy = new WeakMap<HTMLElement, string>();

/** Swaps dark diagrams for their light copies while printing, and back afterwards */
export function swapMermaidForPrint(root: HTMLElement, printing: boolean, remoteImages = false): void {
  for (const b of Array.from(root.querySelectorAll<HTMLElement>(".mermaid-block[data-theme=dark]"))) {
    if (printing) {
      const light = lightSvg.get(`${remoteImages ? 1 : 0}${b.getAttribute("data-src") ?? ""}`);
      if (!light || darkCopy.has(b)) continue;
      darkCopy.set(b, b.innerHTML);
      b.innerHTML = light;
    } else {
      const dark = darkCopy.get(b);
      if (dark == null) continue;
      b.innerHTML = dark;
      darkCopy.delete(b);
    }
  }
}

/** Re-render diagrams after a light/dark switch */
export function resetMermaid(root: HTMLElement) {
  for (const b of Array.from(root.querySelectorAll<HTMLElement>(".mermaid-block.mm-done"))) {
    b.classList.remove("mm-done");
  }
}

export function addHeadingAnchors(root: HTMLElement) {
  for (const h of Array.from(root.querySelectorAll<HTMLElement>("h1[id], h2[id], h3[id], h4[id], h5[id], h6[id]"))) {
    if (h.querySelector(".heading-anchor")) continue;
    const a = document.createElement("a");
    a.className = "heading-anchor";
    a.href = `#${h.id}`;
    a.setAttribute("data-hash", h.id);
    a.setAttribute("aria-label", "Link to this section");
    a.textContent = "#";
    h.prepend(a);
  }
}
