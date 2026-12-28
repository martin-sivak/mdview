// Standalone HTML export: one file with styles, images (as data URIs), math
// (as MathML, so no fonts are needed) and diagrams (inline SVG) embedded.
import docCss from "~/assets/css/doc.css?raw";
import { escapeHtml } from "./plugins";
import { KATEX_OPTIONS, loadKatex } from "./hydrate";
import { sanitizeForExport } from "./render";
import { inlineRemoteImages, prepareExportLinks } from "./exportLinks";

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

export interface ExportOptions {
  title: string;
  userCss: string;
  dark: boolean;
  /** Workspace path of the exported document: links into it stay in-page anchors */
  path?: string;
  /** Remote images are on: try to embed them (they never load from the export) */
  remoteImages?: boolean;
}

export async function buildStandaloneHtml(rendered: HTMLElement, opts: ExportOptions): Promise<string> {
  const clone = rendered.cloneNode(true) as HTMLElement;
  clone.querySelectorAll(".copy-btn, .heading-anchor").forEach((n) => n.remove());
  clone.querySelectorAll(".img-missing, .img-remote").forEach((n) => {
    const s = document.createElement("span");
    s.className = "img-missing";
    s.textContent = n.querySelector("strong")?.textContent ?? "Image";
    n.replaceWith(s);
  });
  // images from the workspace become data URIs
  await Promise.all(
    Array.from(clone.querySelectorAll<HTMLImageElement>("img")).map(async (img) => {
      const src = img.getAttribute("src") ?? "";
      img.removeAttribute("loading");
      img.removeAttribute("data-path");
      if (src.startsWith("blob:")) {
        const blob = await (await fetch(src)).blob();
        img.setAttribute("src", await blobToDataUrl(blob));
      }
    }),
  );
  // math as MathML: renders in every current browser without KaTeX's fonts
  const math = Array.from(clone.querySelectorAll<HTMLElement>(".math[data-tex]"));
  if (math.length) {
    const katex = await loadKatex();
    for (const el of math) {
      el.innerHTML = katex.renderToString(el.getAttribute("data-tex") ?? "", {
        ...KATEX_OPTIONS,
        displayMode: el.classList.contains("math-display"),
        output: "mathml",
      });
    }
  }
  prepareExportLinks(clone, opts.path);
  await inlineRemoteImages(clone, { fetchImages: !!opts.remoteImages });
  clone.querySelectorAll("[data-line]").forEach((n) => n.removeAttribute("data-line"));
  // the exported body is sanitised once more, with mermaid's SVG kept
  const body = sanitizeExport(clone.innerHTML);
  const fonts = `.md-doc{--font-sans:"Geist",system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;--font-mono:"Geist Mono",ui-monospace,SFMono-Regular,Menlo,monospace;--font-serif:"Newsreader",Charter,Georgia,serif;}`;
  const page = `body{margin:0;background:${opts.dark ? "#0d0f10" : "#f6f6f2"};}main{padding:56px 24px 96px;}math[display=block]{overflow-x:auto;}`;
  return `<!DOCTYPE html>
<html lang="en"${opts.dark ? ' class="dark"' : ""}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="mdview (mdview.martin-sivak.com)">
<title>${escapeHtml(opts.title)}</title>
<style>
${docCss}
${fonts}
${page}
${opts.userCss}
</style>
</head>
<body>
<main><article class="md-doc${opts.dark ? " dark" : ""}">
${body}
</article></main>
</body>
</html>
`;
}

function sanitizeExport(html: string): string {
  // the document HTML was sanitised when rendered; Mermaid's SVG and the
  // MathML were added since, so the whole body is sanitised once more
  return sanitizeForExport(html);
}
