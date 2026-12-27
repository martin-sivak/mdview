// After sanitising: point images and links at workspace files. Pure DOM work,
// so it runs the same in the browser and under jsdom in tests.
import { basename, dirname, isExternal, isImage, isMarkdown, join, resolveRef, stem } from "./paths";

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
}

export interface LinkReport {
  missingImages: string[];
  brokenLinks: string[];
  remoteBlocked: number;
}

/** Wiki-link target by name: exact path, then same folder, then anywhere (shortest path wins) */
export function findByName(name: string, from: string, paths: string[], wantImage: boolean): string | undefined {
  const target = name.replace(/\\/g, "/").replace(/^\/+/, "");
  const lower = target.toLowerCase();
  const ok = (p: string) => (wantImage ? isImage(p) || !isMarkdown(p) : isMarkdown(p));
  // "v1.2 notes" has no extension; "pic.png" and "Note.md" do
  const hasExt = /\.[a-z0-9]+$/i.test(basename(target)) && (wantImage || isMarkdown(target));
  const candidates = paths.filter((p) => {
    if (!ok(p)) return false;
    const pl = p.toLowerCase();
    const key = hasExt ? pl : pl.replace(/\.[^/.]+$/, "");
    return key === lower || key.endsWith("/" + lower);
  });
  if (candidates.length === 0) {
    // Obsidian matches the note name regardless of folder: "Note" finds "a/b/Note.md"
    const byStem = paths.filter((p) => ok(p) && (hasExt ? basename(p) : stem(p)).toLowerCase() === basename(lower));
    candidates.push(...byStem);
  }
  if (candidates.length <= 1) return candidates[0];
  const dir = dirname(from);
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
        a.setAttribute("href", `#/${encodeURI(found)}${hash ? "#" + encodeURIComponent(hash) : ""}`);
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
      a.setAttribute("data-hash", decodeURIComponent(href.slice(1)));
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
    // a link to a folder: open its README or index
    const folderEntry = ["README.md", "readme.md", "index.md"].map((n) => join(r.path, n)).find((p) => ctx.has(p));
    const target = ctx.has(r.path) ? r.path : folderEntry;
    if (target && isMarkdown(target)) {
      a.setAttribute("data-internal", target);
      if (r.hash) a.setAttribute("data-hash", r.hash);
      a.setAttribute("href", `#/${encodeURI(target)}${r.hash ? "#" + encodeURIComponent(r.hash) : ""}`);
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
