<script setup lang="ts">
// One rendered document: sanitised HTML, then links and images wired to the
// workspace, then math, code and diagrams enhanced on demand.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { renderMarkdown, type Rendered } from "~/utils/md/render";
import type { LinkReport } from "~/utils/md/links";
import { buildDocument, createSettler, findHashTarget, focusKeyOf, moveChildren, restoreFocus, revertIfRefused } from "~/utils/md/embeds";
import { addHeadingAnchors, hydrateCode, hydrateMath, hydrateMermaid, prepareLightMermaid, resetMermaid, swapMermaidForPrint } from "~/utils/md/hydrate";
import { docHash } from "~/utils/md/paths";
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
  /** Source line (0-based, in the whole file) of the task's `[ ]` */
  /** key: fingerprint of the task's source line (data-task-key) */
  toggleTask: [line: number, checked: boolean, key: string];
  /** A link to something that is not in the workspace was clicked */
  brokenLink: [message: string];
  rendered: [r: Rendered, report: LinkReport];
}>();

const root = ref<HTMLElement | null>(null);
const rendered = computed(() => renderMarkdown(props.text, props.features));
const fm = computed(() => rendered.value.frontMatter);

function fmEntries(): [string, unknown][] {
  return Object.entries(fm.value?.data ?? {});
}
function fmValue(v: unknown): string[] | string {
  // `key:` with nothing after it is YAML null: show it empty, not as "null"
  if (v == null) return "";
  if (Array.isArray(v)) return v.map((x) => (typeof x === "object" ? JSON.stringify(x) : String(x)));
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (v && typeof v === "object") return JSON.stringify(v);
  return String(v);
}

const renders = createSettler();
/** The dark/light re-render of diagrams, which print and export also wait for */
let themeWork: Promise<void> = Promise.resolve();

async function process(run: number) {
  const el = root.value;
  if (!el) return renders.finish(run);
  const r = rendered.value;
  // built detached and moved in only once every image and link is resolved,
  // so the browser never requests a remote or missing image on the way
  const {
    root: built,
    report,
    enhance,
  } = buildDocument({
    html: r.html,
    features: props.features,
    noteText: props.noteText,
    link: {
      path: props.path,
      has: props.has,
      urlFor: props.urlFor,
      paths: props.paths,
      baseUrl: props.baseUrl,
      remoteImages: props.remoteImages,
    },
  });
  // a keyboard toggle (Space on a task) re-renders under the focused element:
  // remember it, and the scroll position, to put both back afterwards
  const focus = focusKeyOf(document.activeElement, el);
  const scroller = el.closest<HTMLElement>("[data-scroller]");
  const top = scroller?.scrollTop ?? 0;
  // one fragment, not a spread: a spread of 100k+ nodes overflows the call stack
  const frag = document.createDocumentFragment();
  moveChildren(built, frag);
  el.replaceChildren(frag);
  addHeadingAnchors(el);
  if (focus && !restoreFocus(el, focus) && scroller) {
    // nothing equivalent: keep focus in the document rather than on <body>
    if (!scroller.hasAttribute("tabindex")) scroller.tabIndex = -1;
    scroller.focus({ preventScroll: true });
  }
  if (focus && scroller) scroller.scrollTop = top;
  emit("rendered", r, report);
  // enhancements are async and run in slices; a newer render cancels the rest
  const stale = () => run !== renders.latest;
  if (enhance.code) await hydrateCode(el, stale);
  if (stale()) return;
  if (enhance.math) await hydrateMath(el, stale);
  if (stale()) return;
  if (enhance.mermaid) {
    await hydrateMermaid(el, props.dark, props.remoteImages);
    if (props.dark && !stale()) await prepareLightMermaid(el, stale, props.remoteImages);
  }
  renders.finish(run);
}

/**
 * Resolves when the latest render is complete: hydrated math, code and
 * diagrams, and in dark mode the light copies printing swaps in
 */
async function whenSettled(): Promise<void> {
  for (;;) {
    const latest = renders.latest;
    await renders.whenSettled();
    await themeWork;
    if (latest === renders.latest) return;
  }
}

watch(
  () => [rendered.value, props.version, props.remoteImages, props.baseUrl] as const,
  () => {
    // counted when scheduled, so a wait that starts before the render runs still covers it
    const run = renders.start();
    nextTick(() => process(run));
  },
  { immediate: true, flush: "post" },
);
watch(
  () => props.dark,
  () => {
    // embedded notes can bring diagrams the host itself does not have
    const el = root.value;
    if (!el?.querySelector(".mermaid-block")) return;
    const dark = props.dark;
    themeWork = (async () => {
      resetMermaid(el);
      await hydrateMermaid(el, dark, props.remoteImages);
      if (dark) await prepareLightMermaid(el, undefined, props.remoteImages);
    })();
  },
);

// print is light even from the dark theme; diagrams carry their own colours,
// so light copies rendered ahead of time are swapped in while printing
const beforePrint = () => root.value && props.dark && swapMermaidForPrint(root.value, true, props.remoteImages);
const afterPrint = () => root.value && swapMermaidForPrint(root.value, false);
onMounted(() => {
  window.addEventListener("beforeprint", beforePrint);
  window.addEventListener("afterprint", afterPrint);
});
onBeforeUnmount(() => {
  window.removeEventListener("beforeprint", beforePrint);
  window.removeEventListener("afterprint", afterPrint);
});

// ---------------------------------------------------------------- events ---

/** Enter or Space on an image slot, remote placeholder or image does what a click does */
function onKeydown(e: KeyboardEvent) {
  if (e.key !== "Enter" && e.key !== " ") return;
  const t = e.target as HTMLElement;
  if (!t.matches?.(".img-missing, .img-remote, img[tabindex]")) return;
  e.preventDefault(); // Space would scroll the page
  t.click();
}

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
    const hadFocus = remote.contains(document.activeElement);
    remote.replaceWith(img);
    // loaded by keyboard: focus moves to the image instead of falling to <body>
    if (hadFocus) {
      img.tabIndex = 0;
      img.focus({ preventScroll: true });
    }
    return;
  }
  if (t instanceof HTMLInputElement && t.type === "checkbox") {
    const line = t.getAttribute("data-task-line");
    // the text lets the source edit find the task if the preview is behind the editor
    if (line != null && !t.disabled && !t.closest(".wikiembed-box")) {
      const before = renders.latest;
      const checked = t.checked;
      emit("toggleTask", Number(line), checked, t.getAttribute("data-task-key") ?? "");
      revertIfRefused(t, checked, () => renders.latest === before);
    }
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
    history.replaceState(null, "", docHash(props.path, a.getAttribute("data-hash")!));
  } else if (a.classList.contains("broken")) {
    e.preventDefault();
    emit("brokenLink", a.title || "That link points to something that is not in this workspace");
  } else if (!/^(?:https?|mailto|tel):/i.test(a.getAttribute("href") ?? "")) {
    // anything left unresolved would navigate the app away (to a 404)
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
  const target = findHashTarget(el, hash);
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

defineExpose({ root, scrollToHash, scrollToLine, rendered, whenSettled });
</script>

<template>
  <article class="md-doc" :class="{ dark }">
    <div v-if="fm && ((fm.data && fmEntries().length) || fm.error)" class="front-matter" aria-label="Front matter">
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
    <div ref="root" class="md-body" @click="onClick" @keydown="onKeydown" @dragover="onDragOver" @dragleave="onDragLeave" @drop="onDrop" />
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
