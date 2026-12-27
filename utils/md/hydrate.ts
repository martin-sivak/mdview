// Browser-only enhancement of a rendered document. Each heavy library (KaTeX,
// highlight.js, Mermaid) is loaded on first use, so a plain document costs
// nothing extra.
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

export async function hydrateMath(root: HTMLElement): Promise<void> {
  const nodes = Array.from(root.querySelectorAll<HTMLElement>(".math:not(.katex-done)"));
  if (nodes.length === 0) return;
  const katex = await loadKatex();
  for (const el of nodes) {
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
  }
}

const LANG_ALIASES: Record<string, string> = { sh: "bash", shell: "bash", zsh: "bash", console: "bash", yml: "yaml", js: "javascript", ts: "typescript", py: "python", rb: "ruby", rs: "rust", kt: "kotlin", "c++": "cpp", "c#": "csharp", cs: "csharp", html: "xml", vue: "xml", svelte: "xml", jsonc: "json", json5: "json", md: "markdown", tex: "latex", ps1: "powershell", golang: "go", dockerfile: "dockerfile", toml: "ini", tsx: "typescript", jsx: "javascript" };

export async function hydrateCode(root: HTMLElement): Promise<void> {
  const blocks = Array.from(root.querySelectorAll<HTMLElement>(".code-block:not(.hl-done)"));
  if (blocks.length === 0) return;
  for (const b of blocks) addCopyButton(b);
  const withLang = blocks.filter((b) => b.dataset.lang);
  if (withLang.length === 0) {
    blocks.forEach((b) => b.classList.add("hl-done"));
    return;
  }
  const hljs = await loadHljs();
  for (const b of blocks) {
    b.classList.add("hl-done");
    const lang = b.dataset.lang;
    const code = b.querySelector("code");
    if (!lang || !code) continue;
    const name = hljs.getLanguage(lang) ? lang : LANG_ALIASES[lang];
    if (!name || !hljs.getLanguage(name)) continue;
    // highlight.js escapes its input; its output contains only spans with classes
    code.innerHTML = hljs.highlight(code.textContent ?? "", { language: name, ignoreIllegals: true }).value;
    code.classList.add("hljs");
  }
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

export async function hydrateMermaid(root: HTMLElement, dark: boolean): Promise<void> {
  const blocks = Array.from(root.querySelectorAll<HTMLElement>(".mermaid-block:not(.mm-done)"));
  if (blocks.length === 0) return;
  const mermaid = await loadMermaid();
  const theme = dark ? "dark" : "default";
  if (theme !== mermaidTheme) {
    // strict: no click handlers or scripts in labels; mermaid sanitises its own output
    mermaid.initialize({ startOnLoad: false, securityLevel: "strict", theme, fontFamily: "inherit" });
    mermaidTheme = theme;
  }
  for (const b of blocks) {
    b.classList.add("mm-done");
    const pre = b.querySelector(".mermaid-src");
    const src = b.getAttribute("data-src") ?? pre?.textContent ?? "";
    b.setAttribute("data-src", src);
    try {
      const { svg } = await mermaid.render(`mdview-mm-${++mermaidSeq}`, src);
      b.innerHTML = svg;
    } catch (e) {
      b.innerHTML = `<div class="callout callout-caution"><div class="callout-title"><span class="callout-icon"></span><span class="callout-label">Diagram error</span></div><div class="callout-body"><p>${escapeHtml(String((e as Error).message ?? e).split("\n")[0]!)}</p><pre class="mermaid-src">${escapeHtml(src)}</pre></div></div>`;
      document.getElementById(`dmdview-mm-${mermaidSeq}`)?.remove();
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
