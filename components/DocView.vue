<script setup lang="ts">
// One rendered document: sanitised HTML, then links and images wired to the
// workspace, then math, code and diagrams enhanced on demand.
import { computed, nextTick, ref, watch } from "vue";
import { renderMarkdown, type Rendered } from "~/utils/md/render";
import { resolveLinks, findByName, type LinkReport } from "~/utils/md/links";
import { addHeadingAnchors, hydrateCode, hydrateMath, hydrateMermaid, resetMermaid } from "~/utils/md/hydrate";
import { slugify } from "~/utils/md/plugins";
import type { FeatureSet } from "~/utils/md/parser";

const props = defineProps<{
  path: string;
  text: string;
  features: FeatureSet;
  dark: boolean;
  remoteImages: boolean;
  baseUrl?: string;
  paths: string[];
  has: (p: string) => boolean;
  urlFor: (p: string) => string | undefined;
  noteText: (p: string) => string | undefined;
  /** Changes when files are added, so references are re-resolved */
  version: number;
}>();

const emit = defineEmits<{
  navigate: [path: string, hash: string];
  download: [path: string];
  image: [src: string, alt: string];
  addImage: [path: string, file: File];
  openUrl: [url: string];
  toggleTask: [index: number, checked: boolean];
  rendered: [r: Rendered, report: LinkReport];
}>();

const root = ref<HTMLElement | null>(null);
const rendered = computed(() => renderMarkdown(props.text, props.features));
const fm = computed(() => rendered.value.frontMatter);

function fmEntries(): [string, unknown][] {
  return Object.entries(fm.value?.data ?? {});
}
function fmValue(v: unknown): string[] | string {
  if (Array.isArray(v)) return v.map((x) => (typeof x === "object" ? JSON.stringify(x) : String(x)));
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (v && typeof v === "object") return JSON.stringify(v);
  return String(v);
}

let seq = 0;
async function process() {
  const el = root.value;
  if (!el) return;
  const run = ++seq;
  el.innerHTML = rendered.value.html;
  embedNotes(el, 0);
  const report = resolveLinks(el, {
    path: props.path,
    has: props.has,
    urlFor: props.urlFor,
    paths: props.paths,
    baseUrl: props.baseUrl,
    remoteImages: props.remoteImages,
  });
  addHeadingAnchors(el);
  el.querySelectorAll<HTMLInputElement>(".task-list-item input[type=checkbox], li > input[type=checkbox]").forEach((c, i) => {
    c.disabled = false;
    c.dataset.task = String(i);
  });
  emit("rendered", rendered.value, report);
  // enhancements are async; a newer render cancels the rest
  const r = rendered.value;
  if (r.hasCode) await hydrateCode(el);
  if (run !== seq) return;
  if (r.hasMath) await hydrateMath(el);
  if (run !== seq) return;
  if (r.hasMermaid) await hydrateMermaid(el, props.dark);
}

/** Obsidian ![[Note]] transclusion, one level deep */
function embedNotes(el: HTMLElement, depth: number) {
  for (const span of Array.from(el.querySelectorAll<HTMLElement>("[data-wikiembed-note]"))) {
    const target = span.getAttribute("data-wikiembed-note") ?? "";
    const [name, heading] = target.split("#");
    const found = name ? findByName(name, props.path, props.paths, false) : undefined;
    const text = found ? props.noteText(found) : undefined;
    const box = document.createElement("div");
    box.className = "wikiembed-box";
    if (!found || text == null || depth > 0) {
      const a = document.createElement("a");
      a.setAttribute("data-wikilink", target);
      a.href = "#";
      a.className = "wikilink";
      a.textContent = target;
      span.replaceWith(a);
      continue;
    }
    let src = text;
    if (heading) {
      // only the section under the heading
      const lines = text.split("\n");
      const start = lines.findIndex((l) => /^#{1,6}\s/.test(l) && slugify(l.replace(/^#+\s*/, "")) === slugify(heading));
      if (start >= 0) {
        const level = /^#+/.exec(lines[start]!)![0].length;
        const end = lines.findIndex((l, i) => i > start && /^#{1,6}\s/.test(l) && /^#+/.exec(l)![0].length <= level);
        src = lines.slice(start, end < 0 ? undefined : end).join("\n");
      }
    }
    const inner = renderMarkdown(src, props.features);
    box.innerHTML = `<div class="wikiembed-head"></div>${inner.html.replace(/\sid="[^"]*"/g, "")}`;
    const head = box.querySelector(".wikiembed-head")!;
    const link = document.createElement("a");
    link.setAttribute("data-wikilink", target);
    link.href = "#";
    link.textContent = `↗ ${target}`;
    head.appendChild(link);
    embedNotes(box, depth + 1);
    (span.closest("p") && span.closest("p")!.textContent!.trim() === span.textContent!.trim() ? span.closest("p")! : span).replaceWith(box);
  }
}

watch(
  () => [rendered.value, props.version, props.remoteImages, props.baseUrl] as const,
  () => nextTick(process),
  { immediate: true, flush: "post" },
);
watch(
  () => props.dark,
  async () => {
    if (!root.value || !rendered.value.hasMermaid) return;
    resetMermaid(root.value);
    await hydrateMermaid(root.value, props.dark);
  },
);

// ---------------------------------------------------------------- events ---

function onClick(e: MouseEvent) {
  const t = e.target as HTMLElement;
  const box = t.closest<HTMLElement>(".img-missing");
  if (box) {
    pickImageFor(box.getAttribute("data-missing")!);
    return;
  }
  const remote = t.closest<HTMLElement>(".img-remote");
  if (remote) {
    const img = document.createElement("img");
    img.src = remote.getAttribute("data-remote-src")!;
    img.referrerPolicy = "no-referrer";
    img.alt = remote.querySelector("strong")?.textContent ?? "";
    remote.replaceWith(img);
    return;
  }
  if (t instanceof HTMLInputElement && t.type === "checkbox" && t.dataset.task) {
    emit("toggleTask", Number(t.dataset.task), t.checked);
    return;
  }
  if (t instanceof HTMLImageElement && !t.closest("a")) {
    emit("image", t.currentSrc || t.src, t.alt);
    return;
  }
  const a = t.closest<HTMLAnchorElement>("a");
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey) return;
  if (a.hasAttribute("data-internal")) {
    e.preventDefault();
    emit("navigate", a.getAttribute("data-internal")!, a.getAttribute("data-hash") ?? "");
  } else if (a.hasAttribute("data-download")) {
    e.preventDefault();
    emit("download", a.getAttribute("data-download")!);
  } else if (a.hasAttribute("data-image")) {
    e.preventDefault();
    emit("image", a.href, a.textContent ?? "");
  } else if (a.hasAttribute("data-remote-md")) {
    e.preventDefault();
    emit("openUrl", a.getAttribute("data-remote-md")!);
  } else if (a.hasAttribute("data-hash")) {
    e.preventDefault();
    scrollToHash(a.getAttribute("data-hash")!);
    history.replaceState(null, "", `#/${encodeURI(props.path)}#${encodeURIComponent(a.getAttribute("data-hash")!)}`);
  } else if (a.getAttribute("href") === "#") {
    e.preventDefault();
  }
}

function pickImageFor(path: string) {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "image/*";
  input.onchange = () => {
    const f = input.files?.[0];
    if (f) emit("addImage", path, f);
  };
  input.click();
}

function slotOf(e: DragEvent) {
  return (e.target as HTMLElement).closest?.<HTMLElement>(".img-missing") ?? null;
}
function onDragOver(e: DragEvent) {
  const slot = slotOf(e);
  if (!slot) return;
  e.preventDefault();
  e.stopPropagation();
  slot.classList.add("drag-over");
}
function onDragLeave(e: DragEvent) {
  slotOf(e)?.classList.remove("drag-over");
}
function onDrop(e: DragEvent) {
  const slot = slotOf(e);
  if (!slot) return;
  e.preventDefault();
  e.stopPropagation();
  slot.classList.remove("drag-over");
  const f = Array.from(e.dataTransfer?.files ?? []).find((x) => x.type.startsWith("image/") || /\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i.test(x.name));
  if (f) emit("addImage", slot.getAttribute("data-missing")!, f);
}

// --------------------------------------------------------------- scrolling ---

function scrollToHash(hash: string) {
  const el = root.value;
  if (!el || !hash) return;
  const esc = (s: string) => CSS.escape(s);
  const target =
    el.querySelector<HTMLElement>(`#${esc(hash)}`) ??
    el.querySelector<HTMLElement>(`#${esc(slugify(hash))}`) ??
    el.querySelector<HTMLElement>(`[name="${esc(hash)}"]`) ??
    Array.from(el.querySelectorAll<HTMLElement>("h1,h2,h3,h4,h5,h6")).find((h) => h.textContent?.replace(/^#/, "").trim().toLowerCase() === hash.toLowerCase());
  if (target) {
    target.scrollIntoView({ block: "start" });
    target.classList.remove("flash");
    void target.offsetWidth;
    target.classList.add("flash");
  }
}

/** Scroll the preview so the block starting at or before `line` is at the top */
function scrollToLine(line: number, behavior: ScrollBehavior = "auto") {
  const el = root.value;
  if (!el) return;
  let best: HTMLElement | null = null;
  for (const n of Array.from(el.querySelectorAll<HTMLElement>(":scope > [data-line]"))) {
    if (Number(n.dataset.line) <= line) best = n;
    else break;
  }
  const scroller = el.closest<HTMLElement>("[data-scroller]");
  if (!scroller) return;
  if (!best) {
    scroller.scrollTo({ top: 0, behavior });
    return;
  }
  const top = best.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 24;
  scroller.scrollTo({ top, behavior });
}

defineExpose({ root, scrollToHash, scrollToLine, rendered });
</script>

<template>
  <article class="md-doc" :class="{ dark }">
    <div v-if="fm && (fm.data || fm.error)" class="front-matter" aria-label="Front matter">
      <dl v-if="fm.data">
        <template v-for="[k, v] in fmEntries()" :key="k">
          <dt>{{ k }}</dt>
          <dd>
            <template v-if="Array.isArray(fmValue(v))">
              <span v-for="(x, i) in fmValue(v)" :key="i" class="fm-chip">{{ x }}</span>
            </template>
            <template v-else>{{ fmValue(v) }}</template>
          </dd>
        </template>
      </dl>
      <p v-else class="math-error" style="margin: 0">Front matter could not be read: {{ fm.error }}</p>
    </div>
    <div ref="root" class="md-body" @click="onClick" @dragover="onDragOver" @dragleave="onDragLeave" @drop="onDrop" />
  </article>
</template>

<style>
.md-body > :first-child {
  margin-top: 0 !important;
}
.md-doc .flash {
  animation: md-target 1.6s ease-out;
}
</style>
