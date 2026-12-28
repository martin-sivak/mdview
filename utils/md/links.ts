// After sanitising: point images and links at workspace files. Pure DOM work,
// so it runs the same in the browser and under jsdom in tests.
import { basename, dirname, docHash, folderEntry, isExternal, isImage, isMarkdown, join, resolveRef, stem } from "./paths";

export interface LinkContext {
  /** Path of the document being shown */
  path: string;
  /** Workspace lookups */
  has(path: string): boolean;
  urlFor(path: string): string | undefined;
  /** All workspace paths, for wiki-link resolution by name */
  paths: string[];
  /** Absolute URL the document came from (documents opened from a URL) */
  baseUrl?: string;
  /** Load images from other sites */
  remoteImages: boolean;
  /**
   * Elements to leave alone, e.g. the contents of an embedded note that were
   * already resolved relative to that note. A callback (say, a WeakSet lookup)
   * rather than an attribute: documents may write any data-* attribute.
   */
  skip?(el: Element): boolean;
}

export interface LinkReport {
  missingImages: string[];
  brokenLinks: string[];
  remoteBlocked: number;
}

interface NameIndex {
  size: number;
  /** every "/"-boundary suffix of the lowercased path, with and without its extension */
  bySuffix: Map<string, string[]>;
  bySuffixNoExt: Map<string, string[]>;
  byBase: Map<string, string[]>;
  byStem: Map<string, string[]>;
  /** answers so far: many links to one common name (`[[index]]`) sort its candidates once */
  found: Map<string, string | undefined>;
}

/**
 * Lookups built once per path list, so resolving a link no longer scans every
 * file (links × files was slow on a large workspace). Keyed by the array: the
 * workspace hands over a new one when its files change; the length check
 * catches an array grown or shrunk in place.
 */
const indexes = new WeakMap<string[], NameIndex>();

function nameIndex(paths: string[]): NameIndex {
  const hit = indexes.get(paths);
  if (hit && hit.size === paths.length) return hit;
  const idx: NameIndex = { size: paths.length, bySuffix: new Map(), bySuffixNoExt: new Map(), byBase: new Map(), byStem: new Map(), found: new Map() };
  const add = (m: Map<string, string[]>, k: string, p: string) => {
    const list = m.get(k);
    if (list) list.push(p);
    else m.set(k, [p]);
  };
  const suffixes = (m: Map<string, string[]>, key: string, p: string) => {
    // the whole key, then what follows each "/"; a key repeated in one path is added once
    add(m, key, p);
    for (let i = key.indexOf("/"); i >= 0; i = key.indexOf("/", i + 1)) add(m, key.slice(i + 1), p);
  };
  for (const p of paths) {
    const pl = p.toLowerCase();
    suffixes(idx.bySuffix, pl, p);
    suffixes(idx.bySuffixNoExt, pl.replace(/\.[^/.]+$/, ""), p);
    add(idx.byBase, basename(p).toLowerCase(), p);
    add(idx.byStem, stem(p).toLowerCase(), p);
  }
  indexes.set(paths, idx);
  return idx;
}

/** Wiki-link target by name: exact path, then same folder, then anywhere (shortest path wins) */
export function findByName(name: string, from: string, paths: string[], wantImage: boolean): string | undefined {
  const target = name.replace(/\\/g, "/").replace(/^\/+/, "");
  const lower = target.toLowerCase();
  const ok = (p: string) => (wantImage ? isImage(p) || !isMarkdown(p) : isMarkdown(p));
  // "v1.2 notes" has no extension; "pic.png" and "Note.md" do
  const hasExt = /\.[a-z0-9]+$/i.test(basename(target)) && (wantImage || isMarkdown(target));
  const idx = nameIndex(paths);
  const dir = dirname(from);
  const memo = `${+wantImage}${+hasExt}${dir.length}:${dir}${lower}`;
  if (idx.found.has(memo)) return idx.found.get(memo);
  const answer = pick(idx, lower, hasExt, ok, dir);
  // it outlives one render (the list rarely changes while typing), so keep it bounded
  if (idx.found.size > 100000) idx.found.clear();
  idx.found.set(memo, answer);
  return answer;
}

function pick(idx: NameIndex, lower: string, hasExt: boolean, ok: (p: string) => boolean, dir: string): string | undefined {
  // the same as matching `key === lower || key.endsWith("/" + lower)` over every path
  let candidates = ((hasExt ? idx.bySuffix : idx.bySuffixNoExt).get(lower) ?? []).filter(ok);
  if (candidates.length === 0) {
    // Obsidian matches the note name regardless of folder: "Note" finds "a/b/Note.md"
    candidates = ((hasExt ? idx.byBase : idx.byStem).get(basename(lower)) ?? []).filter(ok);
  }
  if (candidates.length <= 1) return candidates[0];
  const near = candidates.find((p) => dirname(p) === dir);
  return near ?? [...candidates].sort((a, b) => a.split("/").length - b.split("/").length || a.localeCompare(b))[0];
}

function missingImage(doc: Document, img: HTMLImageElement, path: string): HTMLElement {
  const box = doc.createElement("span");
  box.className = "img-missing";
  box.setAttribute("data-missing", path);
  box.setAttribute("role", "button");
  box.setAttribute("tabindex", "0");
  const alt = img.getAttribute("alt") || basename(path);
  box.innerHTML = `<span class="img-missing-icon" aria-hidden="true"></span><span class="img-missing-text"><strong></strong><span>Drop the image here or click to choose it</span><code></code></span>`;
  box.querySelector("strong")!.textContent = alt;
  box.querySelector("code")!.textContent = path;
  const w = img.getAttribute("width");
  if (w) box.style.width = /^\d+$/.test(w) ? `${w}px` : w;
  return box;
}

function remoteBlocked(doc: Document, src: string, alt: string): HTMLElement {
  const box = doc.createElement("span");
  box.className = "img-remote";
  box.setAttribute("data-remote-src", src);
  box.setAttribute("role", "button");
  box.setAttribute("tabindex", "0");
  box.innerHTML = `<span class="img-missing-text"><strong></strong><span>Remote image not loaded: click to load</span><code></code></span>`;
  box.querySelector("strong")!.textContent = alt || "Image";
  box.querySelector("code")!.textContent = (() => {
    try {
      return new URL(src).host;
    } catch {
      return src;
    }
  })();
  return box;
}

function absolute(ref: string, base?: string): string | undefined {
  if (!base) return undefined;
  try {
    return new URL(ref, base).href;
  } catch {
    return undefined;
  }
}

/** A malformed escape (`#%E0%A4%A`) is kept as written instead of throwing and blanking the document */
function decodeOr(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export function resolveLinks(root: HTMLElement, ctx: LinkContext): LinkReport {
  const doc = root.ownerDocument;
  const report: LinkReport = { missingImages: [], brokenLinks: [], remoteBlocked: 0 };

  const setImage = (img: HTMLImageElement, path: string | undefined, fallbackRef: string) => {
    img.loading = "lazy";
    img.decoding = "async";
    if (path && ctx.has(path)) {
      img.src = ctx.urlFor(path) ?? "";
      img.setAttribute("data-path", path);
      return;
    }
    const abs = absolute(fallbackRef, ctx.baseUrl);
    if (abs && /^https?:/.test(abs)) return setRemote(img, abs);
    const p = path ?? fallbackRef;
    report.missingImages.push(p);
    img.replaceWith(missingImage(doc, img, p));
  };
  const setRemote = (img: HTMLImageElement, src: string) => {
    img.referrerPolicy = "no-referrer";
    img.loading = "lazy";
    if (!/^https?:/i.test(src) && !/^data:image\//i.test(src)) {
      img.remove();
      return;
    }
    if (!ctx.remoteImages && /^https?:/i.test(src)) {
      report.remoteBlocked++;
      img.replaceWith(remoteBlocked(doc, src, img.getAttribute("alt") ?? ""));
      return;
    }
    img.src = src;
  };

  for (const img of Array.from(root.querySelectorAll<HTMLImageElement>("img"))) {
    if (ctx.skip?.(img)) continue;
    const embed = img.getAttribute("data-wikiembed");
    if (embed) {
      const name = embed.split("#")[0]!;
      setImage(img, findByName(name, ctx.path, ctx.paths, true) ?? join(dirname(ctx.path), name), name);
      continue;
    }
    const src = img.getAttribute("src") ?? "";
    if (!src) continue;
    if (isExternal(src)) {
      setRemote(img, src);
      continue;
    }
    const r = resolveRef(ctx.path, src);
    setImage(img, r?.path, src);
  }

  for (const a of Array.from(root.querySelectorAll<HTMLAnchorElement>("a"))) {
    if (ctx.skip?.(a)) continue;
    const wiki = a.getAttribute("data-wikilink");
    if (wiki !== null) {
      const [page, ...rest] = wiki.split("#");
      const hash = rest.join("#").replace(/^\^/, "");
      if (!page) {
        a.setAttribute("href", `#${hash}`);
        a.setAttribute("data-hash", hash);
        continue;
      }
      const found = findByName(page, ctx.path, ctx.paths, false);
      if (found) {
        a.setAttribute("data-internal", found);
        if (hash) a.setAttribute("data-hash", hash);
        a.setAttribute("href", docHash(found, hash));
      } else {
        a.classList.add("broken");
        a.title = `“${page}” is not in this workspace`;
        report.brokenLinks.push(page);
      }
      continue;
    }
    const href = a.getAttribute("href");
    if (href == null) continue;
    if (href.startsWith("#")) {
      // footnotes and in-page anchors stay in the page
      a.setAttribute("data-hash", decodeOr(href.slice(1)));
      continue;
    }
    if (isExternal(href)) {
      if (/^(https?|mailto|tel):/i.test(href)) {
        a.target = "_blank";
        a.rel = "noopener noreferrer";
      }
      continue;
    }
    const r = resolveRef(ctx.path, href);
    if (!r) continue;
    // a link to a folder: open its README or index (any case, any Markdown extension, as when opening a workspace)
    const target = ctx.has(r.path) ? r.path : folderEntry(r.path, ctx.paths);
    if (target && isMarkdown(target)) {
      a.setAttribute("data-internal", target);
      if (r.hash) a.setAttribute("data-hash", r.hash);
      a.setAttribute("href", docHash(target, r.hash));
    } else if (target && isImage(target)) {
      a.setAttribute("data-image", target);
      a.setAttribute("href", ctx.urlFor(target) ?? "#");
      a.removeAttribute("target");
    } else if (target) {
      // other files download: never navigate to a blob (HTML in a blob would run on this origin)
      a.setAttribute("data-download", target);
      a.setAttribute("href", "#");
      a.title = `Download ${basename(target)}`;
    } else {
      const abs = absolute(href, ctx.baseUrl);
      if (abs && /^https?:/.test(abs)) {
        a.href = abs;
        if (isMarkdown(new URL(abs).pathname)) a.setAttribute("data-remote-md", abs);
        else {
          a.target = "_blank";
          a.rel = "noopener noreferrer";
        }
      } else {
        a.classList.add("broken");
        a.title = `${r.path} is not in this workspace`;
        report.brokenLinks.push(r.path);
      }
    }
  }
  return report;
}
