<script setup lang="ts">
// Quick tour: a spotlight walks through the main controls ([data-tour] targets).
// Steps whose target is not on screen (e.g. on a phone) show as a centred card.
import { computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { lsSet } from "~/utils/md/storage";

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ close: [] }>();

const STEPS = [
  {
    target: "",
    title: "Welcome to mdview",
    body: "A one-minute tour of the controls. Everything here runs in your browser: nothing you open is uploaded. Use the arrow keys or the buttons below.",
  },
  {
    target: "tree",
    title: "Your files",
    body: "Every document and image you opened, as folders. Click a document to read it; images open large. Filter the list or remove a file with ×. ⌘\\ hides the list.",
  },
  {
    target: "doc",
    title: "The document",
    body: "Links to other files open them here, footnotes and headings jump, images zoom on click, and task boxes can be ticked. A dashed box marks an image the document expects but you have not added: drop the image on it.",
  },
  {
    target: "outline",
    title: "On this page",
    body: "The headings of the document, with the section you are reading highlighted, plus reading time. Click to jump.",
  },
  {
    target: "open",
    title: "Open more",
    body: "Files, a zip, a whole folder, a link (a raw .md, a zip, or any GitHub file, folder or repository) or pasted text. Or drag files anywhere: drop on the left half to open them as a new workspace, on the right half to add them to this one.",
  },
  {
    target: "workspace",
    title: "Workspaces",
    body: "Each folder, zip or link you open is a workspace of its own, kept on this device. Click its name (on small screens, at the top of the file list) to switch to another, start a new one, rename it or delete it.",
  },
  { target: "search", title: "Search everything", body: "⌘K finds a file by name or any text across all documents, and takes you to the match." },
  {
    target: "edit",
    title: "Edit",
    body: "⌘E opens the source next to the preview, which follows as you scroll. Paste or drop an image into the editor and it is saved into the workspace and linked for you. Edited files are marked until you download them.",
  },
  {
    target: "style",
    title: "Make it yours",
    body: "Pick a preset or restyle any element: fonts, sizes, colours, spacing, borders, heading numbers. Switch the Markdown flavour (GitHub, Obsidian, Pandoc, MkDocs, CommonMark) under Syntax. Export your style to reuse it.",
  },
  {
    target: "export",
    title: "Take it with you",
    body: "Print or save as PDF with your styles, a standalone HTML page with images and math embedded, the Markdown file, or the whole workspace as a zip.",
  },
  {
    target: "help",
    title: "That's it",
    body: "The full guide, a syntax reference and keyboard shortcuts are under this menu, along with this tour. Your workspaces are remembered on this device until you delete them.",
  },
];

const i = ref(0);
const rect = ref<DOMRect | null>(null);
const card = ref<HTMLElement | null>(null);
const step = computed(() => STEPS[i.value]!);

function measure() {
  const t = step.value.target;
  const el = t ? document.querySelector<HTMLElement>(`[data-tour="${t}"]`) : null;
  const r = el?.getBoundingClientRect();
  rect.value = r && r.width > 0 && r.height > 0 ? r : null;
}

const spot = computed(() => {
  const r = rect.value;
  if (!r) return null;
  const pad = 6;
  const top = Math.max(4, r.top - pad);
  const left = Math.max(4, r.left - pad);
  return { top, left, width: Math.min(innerWidth - 8 - left, r.width + pad * 2), height: Math.min(innerHeight - 8 - top, r.height + pad * 2) };
});

const cardStyle = computed(() => {
  const s = spot.value;
  const w = Math.min(360, innerWidth - 32);
  if (!s) return { left: `${(innerWidth - w) / 2}px`, top: "30vh", width: `${w}px` };
  // beside large targets, below small ones
  const big = s.height > innerHeight * 0.5;
  let left: number;
  let top: number;
  if (big) {
    left = s.left + s.width + 16 + w < innerWidth ? s.left + s.width + 16 : s.left - 16 - w >= 0 ? s.left - 16 - w : (innerWidth - w) / 2;
    if (left === (innerWidth - w) / 2) top = innerHeight - 280;
    else top = Math.min(innerHeight - 260, s.top + 80);
  } else {
    left = Math.min(Math.max(16, s.left + s.width / 2 - w / 2), innerWidth - w - 16);
    top = s.top + s.height + 14;
    if (top > innerHeight - 230) top = Math.max(16, s.top - 230);
  }
  return { left: `${left}px`, top: `${top}px`, width: `${w}px` };
});

function go(d: number) {
  const n = i.value + d;
  if (n < 0) return;
  if (n >= STEPS.length) return finish();
  i.value = n;
}
function finish() {
  lsSet("mdview.tour.done", "1");
  emit("close");
}
function onKey(e: KeyboardEvent) {
  if (!props.open) return;
  const onButton = document.activeElement instanceof HTMLButtonElement && card.value?.contains(document.activeElement);
  if (e.key === "Tab") {
    // aria-modal promises the rest of the page is out of reach: keep Tab
    // cycling through the card's buttons
    e.preventDefault();
    const items = Array.from(card.value?.querySelectorAll<HTMLElement>("button") ?? []);
    if (!items.length) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = at < 0 ? (e.shiftKey ? items.length - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + items.length) % items.length;
    items[next]!.focus();
  } else if (e.key === "ArrowRight" || (e.key === "Enter" && !onButton)) {
    // Enter on Skip or Back must do what that button says, not "Next"
    e.preventDefault();
    go(1);
  } else if (e.key === "ArrowLeft") go(-1);
  else if (e.key === "Escape") {
    // the tour's own Esc: the drawer or Settings beneath stay as they are
    e.preventDefault();
    e.stopPropagation();
    finish();
  }
}

// focus goes back where it was when the tour started
let returnTo: HTMLElement | null = null;

watch(
  () => props.open,
  async (o) => {
    if (o) {
      returnTo = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
      i.value = 0;
      window.addEventListener("keydown", onKey, true);
      window.addEventListener("resize", measure);
      await nextTick();
      measure();
      card.value?.focus();
    } else {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("resize", measure);
      const el = returnTo;
      returnTo = null;
      await nextTick();
      if (el?.isConnected && el.offsetParent !== null) el.focus();
    }
  },
);
watch(i, async () => {
  await nextTick();
  measure();
});
onBeforeUnmount(() => {
  window.removeEventListener("keydown", onKey, true);
  window.removeEventListener("resize", measure);
});
</script>

<template>
  <div v-if="open" class="no-print fixed inset-0 z-[70]" role="dialog" aria-modal="true" :aria-label="`Tour step ${i + 1}: ${step.title}`">
    <div v-if="spot" class="spot" :style="{ top: spot.top + 'px', left: spot.left + 'px', width: spot.width + 'px', height: spot.height + 'px' }" />
    <div v-else class="absolute inset-0 bg-black/45" />
    <div ref="card" class="tour-card" :style="cardStyle" tabindex="-1">
      <p class="mono text-muted text-[11.5px]">{{ i + 1 }} / {{ STEPS.length }}</p>
      <h2 class="mt-1 text-[16px] font-medium">{{ step.title }}</h2>
      <!-- read out each step as it changes; focus stays on the buttons so Next can be pressed again -->
      <p class="sr-only" aria-live="polite" aria-atomic="true">Step {{ i + 1 }} of {{ STEPS.length }}: {{ step.title }}. {{ step.body }}</p>
      <p class="text-body mt-1.5 text-[13.5px] leading-relaxed">{{ step.body }}</p>
      <div class="mt-4 flex items-center gap-2">
        <button type="button" class="ul text-muted text-[12.5px]" @click="finish">Skip tour</button>
        <button v-if="i > 0" type="button" class="btn btn-line ml-auto" @click="go(-1)">Back</button>
        <button type="button" class="btn btn-solid" :class="{ 'ml-auto': i === 0 }" @click="go(1)">{{ i === STEPS.length - 1 ? "Done" : "Next" }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.spot {
  position: absolute;
  border-radius: 10px;
  box-shadow:
    0 0 0 2px var(--accent),
    0 0 0 9999px rgba(8, 10, 11, 0.5);
  transition: all 0.25s ease;
  pointer-events: none;
}
.tour-card {
  position: absolute;
  padding: 16px 18px;
  border: 1px solid var(--line);
  border-radius: 12px;
  background: var(--surface);
  box-shadow: 0 18px 48px -12px var(--shadow);
  transition:
    top 0.25s ease,
    left 0.25s ease;
  outline: none;
}
/* the spotlight and card glide between targets; not for people who asked for less motion */
@media (prefers-reduced-motion: reduce) {
  .spot,
  .tour-card {
    transition: none;
  }
}
</style>
