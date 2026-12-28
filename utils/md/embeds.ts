// Sanitised HTML -> the DOM the viewer shows: Obsidian ![[Note]] transclusion,
// links and images resolved, task checkboxes wired. Everything happens in a
// detached document, so the browser fetches nothing (no remote image while
// remote images are off, no request for a missing `pics/x.png` to the server)
// until references are resolved. Pure DOM work, so it runs under jsdom too.
import { renderMarkdown } from "./render";
import { findByName, resolveLinks, type LinkContext, type LinkReport } from "./links";
import { slugify } from "./plugins";
import type { FeatureSet } from "./parser";

export interface BuildOptions {
  /** Sanitised HTML of the document */
  html: string;
  features: FeatureSet;
  link: LinkContext;
  noteText(path: string): string | undefined;
}

/** Hebrew, Arabic, Syriac, Thaana, N'Ko, Samaritan, Mandaic and their presentation forms */
const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;
const DIR_AUTO = "p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th, dt, dd, figcaption, .callout-title";

/** Attribute-selector string, without relying on CSS.escape (absent in jsdom) */
function attrValue(s: string): string {
  return `"${s.replace(/["\\]/g, "\\$&").replace(/\n/g, "\\a ")}"`;
}

function byId(root: ParentNode, id: string): HTMLElement | null {
  return id ? root.querySelector<HTMLElement>(`[id=${attrValue(id)}]`) : null;
}

/**
 * The element a `#hash` points at: an id, a block reference (`^id`; wiki links
 * drop the caret), a slug, a name, then a heading by its text
 */
export function findHashTarget(root: ParentNode, hash: string): HTMLElement | null {
  if (!hash) return null;
  return (
    byId(root, hash) ??
    byId(root, `^${hash}`) ??
    byId(root, slugify(hash)) ??
    root.querySelector<HTMLElement>(`[name=${attrValue(hash)}]`) ??
    Array.from(root.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6")).find(
      (h) => h.textContent?.replace(/^#/, "").trim().toLowerCase() === hash.toLowerCase(),
    ) ??
    null
  );
}

/**
 * Moves every child of `from` to the end of `to`. No spread: `append(...nodes)`
 * passes each node as an argument and overflows the call stack past ~100k
 * (a 400 KB document of short paragraphs rendered blank).
 */
export function moveChildren(from: Node, to: Node): void {
  const frag = (to.ownerDocument ?? (to as Document)).createDocumentFragment();
  while (from.firstChild) frag.appendChild(from.firstChild);
  to.appendChild(frag);
}

function mergeReport(into: LinkReport, r: LinkReport) {
  for (const x of r.missingImages) into.missingImages.push(x);
  for (const x of r.brokenLinks) into.brokenLinks.push(x);
  into.remoteBlocked += r.remoteBlocked;
}

const HEADING = /^H([1-6])$/;

/** Only the part of a rendered note that `#Heading` or `#^block` names; null if it is not there */
function section(content: HTMLElement, rendered: ReturnType<typeof renderMarkdown>, ref: string): Node[] | null {
  if (ref.startsWith("^")) {
    const block = byId(content, ref);
    if (!block) return null;
    const list = block.parentElement;
    if (block.tagName !== "LI" || !list || !/^[OU]L$/.test(list.tagName)) return [block];
    // a list item needs its list; an ordered one keeps its number
    const wrap = list.cloneNode(false) as HTMLElement;
    wrap.removeAttribute("id");
    if (list.tagName === "OL") {
      const index = Array.from(list.children)
        .filter((c) => c.tagName === "LI")
        .indexOf(block);
      wrap.setAttribute("start", String(((list as HTMLOListElement).start || 1) + index));
    }
    wrap.appendChild(block);
    return [wrap];
  }
  const want = slugify(ref);
  const h = rendered.headings.find((x) => x.id === ref || x.id === want || slugify(x.text) === want);
  const el = h ? byId(content, h.id) : null;
  if (!el) return null;
  const level = Number(HEADING.exec(el.tagName)?.[1] ?? 6);
  const nodes: Node[] = [el];
  for (let n = el.nextSibling; n; n = n.nextSibling) {
    const m = n instanceof Element ? HEADING.exec(n.tagName) : null;
    if (m && Number(m[1]) <= level) break;
    nodes.push(n);
  }
  return nodes;
}

/** Footnotes a section refers to, which stayed behind in the full note, appended to it */
/** Every id in a tree, looked up in O(1): many links each searching the tree were quadratic */
function idMap(root: ParentNode): Map<string, HTMLElement> {
  const m = new Map<string, HTMLElement>();
  for (const el of Array.from(root.querySelectorAll<HTMLElement>("[id]"))) if (!m.has(el.id)) m.set(el.id, el);
  return m;
}

function appendFootnotes(part: HTMLElement, full: HTMLElement) {
  const items = new Set<HTMLLIElement>();
  const ids = idMap(full);
  for (const a of Array.from(part.querySelectorAll<HTMLAnchorElement>("a[href^='#']"))) {
    let id = a.getAttribute("href")!.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {
      /* keep it as written */
    }
    const li = ids.get(id)?.closest<HTMLLIElement>(".footnotes li");
    if (li) items.add(li);
  }
  if (!items.size) return;
  const doc = part.ownerDocument;
  const sep = doc.createElement("hr");
  sep.className = "footnotes-sep";
  const sec = doc.createElement("section");
  sec.className = "footnotes";
  const ol = doc.createElement("ol");
  ol.className = "footnotes-list";
  // keep each note's own number
  const number = new Map<Element, number>();
  for (const li of items) if (!number.has(li)) Array.from(li.parentElement!.children).forEach((c, i) => number.set(c, i + 1));
  for (const li of items) {
    const copy = li.cloneNode(true) as HTMLLIElement;
    copy.value = number.get(li)!;
    ol.appendChild(copy);
  }
  sec.appendChild(ol);
  part.append(sep, sec);
}

function wikilinkTo(doc: Document, target: string): HTMLAnchorElement {
  const a = doc.createElement("a");
  a.setAttribute("data-wikilink", target);
  a.setAttribute("href", "#");
  a.className = "wikilink";
  a.textContent = target;
  return a;
}

interface Pending {
  box: HTMLElement;
  content: HTMLElement;
}

/**
 * Replaces each ![[Note]] in `root` with a box holding the note, one level
 * deep. The note's content is resolved against its own path and kept
 * detached until the host's link pass is done, so that pass never touches it.
 */
/** Per-build embed budget: a note embedding itself or a big note many times must not freeze the tab */
export const EMBED_LIMITS = { count: 50, bytes: 2_000_000 };

interface Budget {
  n: number;
  bytes: number;
  /** Each note is rendered once per build, however often it is embedded */
  rendered: Map<string, ReturnType<typeof renderMarkdown>>;
}

function embedNotes(root: HTMLElement, opts: BuildOptions, depth: number, report: LinkReport, counter: Budget): Pending[] {
  const doc = root.ownerDocument;
  const pending: Pending[] = [];
  for (const span of Array.from(root.querySelectorAll<HTMLElement>("[data-wikiembed-note]"))) {
    const target = span.getAttribute("data-wikiembed-note") ?? "";
    const hashAt = target.indexOf("#");
    const name = hashAt >= 0 ? target.slice(0, hashAt) : target;
    const ref = hashAt >= 0 ? target.slice(hashAt + 1) : "";
    const found = name ? findByName(name, opts.link.path, opts.link.paths, false) : undefined;
    const text = found ? opts.noteText(found) : undefined;
    if (!found || text == null || depth > 0 || found === opts.link.path) {
      span.replaceWith(wikilinkTo(doc, target));
      continue;
    }
    if (counter.n >= EMBED_LIMITS.count || counter.bytes + text.length > EMBED_LIMITS.bytes) {
      const a = wikilinkTo(doc, target);
      a.title = "Too many embeds in this document: shown as a link";
      span.replaceWith(a);
      continue;
    }
    counter.bytes += text.length;
    let inner = counter.rendered.get(found);
    if (!inner) {
      inner = renderMarkdown(text, opts.features);
      counter.rendered.set(found, inner);
    }
    let content = doc.createElement("div");
    content.innerHTML = inner.html;
    if (ref) {
      const part = section(content, inner, ref);
      const only = doc.createElement("div");
      if (part) {
        for (const n of part) only.appendChild(n);
        appendFootnotes(only, content);
      } else {
        const p = doc.createElement("p");
        p.className = "wikiembed-missing";
        const em = doc.createElement("em");
        em.textContent = `Unable to find section “${ref}” in ${name}`;
        p.appendChild(em);
        only.appendChild(p);
      }
      content = only;
    }
    // an embedded task's line belongs to another file: read-only here
    for (const c of Array.from(content.querySelectorAll<HTMLInputElement>("input[type=checkbox]"))) {
      c.disabled = true;
      c.removeAttribute("data-task-line");
    }
    const nested = embedNotes(content, { ...opts, link: { ...opts.link, path: found } }, depth + 1, report, counter);
    nested.forEach((p) => moveChildren(p.content, p.box));
    // ids and in-page links get a per-embed prefix, so the embed's footnotes
    // and headings neither collide with the host's nor jump to them
    const prefix = `embed-${++counter.n}-`;
    for (const el of Array.from(content.querySelectorAll<HTMLElement>("[id]"))) el.id = prefix + el.id;
    for (const a of Array.from(content.querySelectorAll<HTMLAnchorElement>("a[href^='#']"))) {
      const href = a.getAttribute("href")!;
      if (href !== "#" && !a.hasAttribute("data-wikilink")) a.setAttribute("href", `#${prefix}${href.slice(1)}`);
    }
    mergeReport(report, resolveLinks(content, { ...opts.link, path: found }));
    // [[#Heading]] inside the embed means the embedded note's heading
    let ids: Map<string, HTMLElement> | null = null;
    for (const a of Array.from(content.querySelectorAll<HTMLAnchorElement>("a[data-wikilink^='#']"))) {
      const raw = a.getAttribute("data-wikilink")!.slice(1);
      ids ??= idMap(content);
      const hit = ids.get(prefix + raw) ?? ids.get(prefix + slugify(raw));
      if (!hit) continue;
      a.setAttribute("data-hash", hit.id);
      a.setAttribute("href", `#${encodeURIComponent(hit.id)}`);
    }
    const box = doc.createElement("div");
    box.className = "wikiembed-box";
    const head = doc.createElement("div");
    head.className = "wikiembed-head";
    const link = doc.createElement("a");
    link.setAttribute("data-wikilink", target);
    link.setAttribute("href", "#");
    link.textContent = `↗ ${target}`;
    head.appendChild(link);
    box.appendChild(head);
    const p = span.closest("p");
    (p && p.textContent!.trim() === span.textContent!.trim() ? p : span).replaceWith(box);
    pending.push({ box, content });
  }
  return pending;
}

/** The document's DOM, built detached; move its children into the live element */
/** What needs enhancing, embeds included (the host's own render flags miss an embed's math or code) */
export interface Enhance {
  code: boolean;
  math: boolean;
  mermaid: boolean;
}

export function buildDocument(opts: BuildOptions): { root: HTMLElement; report: LinkReport; enhance: Enhance } {
  // a document without a browsing context: nothing in it loads
  const doc = document.implementation.createHTMLDocument("");
  const root = doc.createElement("div");
  root.innerHTML = opts.html;
  const report: LinkReport = { missingImages: [], brokenLinks: [], remoteBlocked: 0 };
  const pending = embedNotes(root, opts, 0, report, { n: 0, bytes: 0, rendered: new Map() });
  // the host pass runs before embedded content is attached, so it never
  // re-resolves links that were resolved against the embedded note's folder
  const host = resolveLinks(root, opts.link);
  report.missingImages = host.missingImages.concat(report.missingImages);
  report.brokenLinks = host.brokenLinks.concat(report.brokenLinks);
  report.remoteBlocked += host.remoteBlocked;
  for (const p of pending) moveChildren(p.content, p.box);
  // right-to-left paragraphs (Arabic, Hebrew) take their direction from their
  // text; skipped when there is no RTL script at all, which keeps huge documents cheap
  if (RTL.test(root.textContent ?? "")) {
    for (const el of Array.from(root.querySelectorAll<HTMLElement>(DIR_AUTO))) if (!el.hasAttribute("dir")) el.setAttribute("dir", "auto");
  }
  // only the host's own task items can be toggled; each knows its source line
  for (const c of Array.from(root.querySelectorAll<HTMLInputElement>("input[type=checkbox]"))) {
    c.disabled = !(c.hasAttribute("data-task-line") && !c.closest(".wikiembed-box"));
  }
  // images open the lightbox on click; keyboard users reach them by Tab
  for (const img of Array.from(root.querySelectorAll<HTMLImageElement>("img[src]"))) {
    if (img.closest("a")) continue;
    img.tabIndex = 0;
  }
  const enhance = { code: !!root.querySelector(".code-block"), math: !!root.querySelector(".math"), mermaid: !!root.querySelector(".mermaid-block") };
  return { root, report, enhance };
}

/**
 * After a task checkbox is clicked: an accepted toggle changes the source, and
 * the re-render replaces the box before the next macrotask. If the same render
 * is still showing, the toggle was refused, so the box goes back to its state.
 */
export function revertIfRefused(box: HTMLInputElement, checked: boolean, sameRender: () => boolean): void {
  setTimeout(() => {
    if (sameRender() && box.isConnected) box.checked = !checked;
  }, 0);
}

// ------------------------------------------------------------------- focus ---

/** What had focus in the document, described so the same thing can be found after a re-render */
export type FocusKey = { task: number; key: string } | { image: string } | { index: number };

const FOCUSABLE = "a[href], input:not([disabled]), button, [tabindex]:not([tabindex='-1'])";

const taskKeyOf = (box: Element) => box.getAttribute("data-task-key") ?? "";

export function focusKeyOf(active: Element | null, root: HTMLElement): FocusKey | null {
  if (!active || active === root || !root.contains(active)) return null;
  if (active instanceof HTMLInputElement && active.hasAttribute("data-task-line"))
    return { task: Number(active.getAttribute("data-task-line")), key: taskKeyOf(active) };
  const slot = active.closest("[data-missing]");
  if (slot) return { image: slot.getAttribute("data-missing")! };
  const path = active.getAttribute("data-path");
  if (active instanceof HTMLImageElement && path) return { image: path };
  return { index: Array.from(root.querySelectorAll(FOCUSABLE)).indexOf(active) };
}

/**
 * Focuses the re-rendered counterpart of what had focus: the task on the same
 * line (or with the same text, if lines moved), the image a slot turned into,
 * or the element at the same position. False if there is none.
 */
export function restoreFocus(root: HTMLElement, key: FocusKey): boolean {
  let target: HTMLElement | null = null;
  if ("task" in key) {
    const boxes = Array.from(root.querySelectorAll<HTMLInputElement>("input[data-task-line]:not([disabled])"));
    const line = (b: HTMLInputElement) => Number(b.getAttribute("data-task-line"));
    target =
      // the same task on the same line, else (lines moved) the nearest with
      // the same source, else whatever task is on that line now
      boxes.find((b) => line(b) === key.task && taskKeyOf(b) === key.key) ??
      boxes.filter((b) => taskKeyOf(b) === key.key).sort((a, b) => Math.abs(line(a) - key.task) - Math.abs(line(b) - key.task))[0] ??
      boxes.find((b) => line(b) === key.task) ??
      null;
  } else if ("image" in key) {
    const v = attrValue(key.image);
    target = root.querySelector<HTMLElement>(`[data-missing=${v}], img[data-path=${v}]`);
  } else if (key.index >= 0) {
    target = root.querySelectorAll<HTMLElement>(FOCUSABLE)[key.index] ?? null;
  }
  if (!target) return false;
  target.focus({ preventScroll: true });
  return root.ownerDocument.activeElement === target;
}

// --------------------------------------------------------------- settling ---

/**
 * Tracks renders so print and export can wait for the document to be complete
 * (math, code and diagrams hydrated). `start` is called when a render is
 * scheduled, `finish` when its hydration is done; `whenSettled` resolves once
 * the latest render has finished. A newer render supersedes an older one:
 * waiters move on to it and never resolve with a stale DOM.
 */
export function createSettler() {
  let latest = 0;
  let finished = 0;
  let waiters: (() => void)[] = [];
  return {
    start(): number {
      return ++latest;
    },
    get latest(): number {
      return latest;
    },
    finish(id: number): void {
      if (id !== latest) return;
      finished = id;
      const w = waiters;
      waiters = [];
      w.forEach((f) => f());
    },
    whenSettled(): Promise<void> {
      if (finished === latest) return Promise.resolve();
      return new Promise((resolve) => waiters.push(resolve));
    },
  };
}
