// Link and checkbox clean-up for the standalone HTML export (kept apart from
// exportHtml.ts, which pulls in the stylesheet, so it can be unit tested).
import { readCapped } from "./remote";

/**
 * Make links and checkboxes fit a single file opened on its own. Links to other
 * workspace documents, images or files (data-internal, data-image,
 * data-download) would point at files that are not next to the export, so
 * they become plain text; a link into this same document keeps its #anchor.
 * Task checkboxes are re-enabled for the live view, but in the export ticking
 * one changes nothing, so they are disabled again.
 */
export function prepareExportLinks(root: HTMLElement, path?: string): void {
  root.querySelectorAll<HTMLAnchorElement>("a[data-internal], a[data-image], a[data-download]").forEach((a) => {
    const hash = a.getAttribute("data-hash");
    if (path && a.getAttribute("data-internal") === path) {
      a.setAttribute("href", hash ? `#${encodeURIComponent(hash)}` : "#");
      for (const n of ["data-internal", "target", "rel"]) a.removeAttribute(n);
      return;
    }
    const span = document.createElement("span");
    span.className = "export-unlinked";
    span.title = a.getAttribute("data-internal") ?? a.getAttribute("data-image") ?? a.getAttribute("data-download") ?? "";
    span.append(...Array.from(a.childNodes));
    a.replaceWith(span);
  });
  root.querySelectorAll<HTMLInputElement>("input[type=checkbox]").forEach((c) => {
    c.disabled = true;
    c.setAttribute("disabled", "");
    c.removeAttribute("data-task");
  });
}

const REMOTE = /^(https?:)?\/\//i;

function toDataUrl(bytes: Uint8Array, type: string): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${type};base64,${btoa(bin)}`;
}

function placeholder(doc: Document, alt: string, url: string): HTMLElement {
  const s = doc.createElement("span");
  s.className = "img-missing";
  s.textContent = `[image: ${alt || "untitled"} — ${url}]`;
  return s;
}

export interface InlineOptions {
  /** Remote images are allowed in this session: try to embed them */
  fetchImages: boolean;
  fetcher?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
}

/**
 * An exported file must never load anything from the network when it is
 * opened (that would tell a remote site who reads it). Remote images are
 * embedded as data URIs when remote images are on and the fetch works within
 * the time and size limits; otherwise they become a text placeholder
 * "[image: alt — url]". Anything else that could load a remote resource
 * (srcset, media sources, SVG hrefs, inline style urls) is removed.
 */
export async function inlineRemoteImages(root: HTMLElement, opts: InlineOptions): Promise<void> {
  const doc = root.ownerDocument;
  const fetcher = opts.fetcher ?? fetch;
  const maxBytes = opts.maxBytes ?? 5 * 1024 * 1024;
  const timeoutMs = opts.timeoutMs ?? 8000;
  await Promise.all(
    Array.from(root.querySelectorAll<HTMLImageElement>("img")).map(async (img) => {
      img.removeAttribute("srcset");
      const src = img.getAttribute("src") ?? "";
      if (!REMOTE.test(src)) return;
      const alt = img.getAttribute("alt") ?? "";
      if (opts.fetchImages) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        try {
          const res = await fetcher(new URL(src, "https://x.invalid").href, { credentials: "omit", referrerPolicy: "no-referrer", signal: ctrl.signal });
          const type = (res.headers.get("content-type") ?? "").split(";")[0]!.trim();
          // SVG could itself reference remote files: only raster images are embedded
          if (res.ok && /^image\/(png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)$/i.test(type)) {
            img.setAttribute("src", toDataUrl(await readCapped(res, maxBytes), type));
            return;
          }
        } catch {
          /* timeout, CORS, too large: fall through to the placeholder */
        } finally {
          clearTimeout(timer);
        }
      }
      img.replaceWith(placeholder(doc, alt, src));
    }),
  );
  // other ways a document could make the browser fetch something
  root.querySelectorAll("source, video, audio, track, iframe, object, embed, link, picture > source").forEach((n) => {
    const url = n.getAttribute("src") ?? n.getAttribute("srcset") ?? n.getAttribute("data") ?? "";
    if (n.tagName === "SOURCE" || n.tagName === "TRACK") n.remove();
    else n.replaceWith(placeholder(doc, n.tagName.toLowerCase(), url));
  });
  root.querySelectorAll<HTMLElement>("*").forEach((n) => {
    if (n.tagName !== "A") {
      for (const a of ["href", "xlink:href", "poster", "background"]) {
        const v = n.getAttribute(a);
        if (v && REMOTE.test(v.trim())) n.removeAttribute(a);
      }
    }
    const style = n.getAttribute("style");
    if (style && /url\s*\(|image-set|\\/i.test(style)) n.removeAttribute("style");
  });
}
