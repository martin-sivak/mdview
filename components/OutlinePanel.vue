<script setup lang="ts">
// Table of contents with the section being read highlighted.
import { computed, onBeforeUnmount, ref, watch } from "vue";
import type { Heading } from "~/utils/md/plugins";

const props = defineProps<{ headings: Heading[]; scroller: HTMLElement | null; words: number; version: number }>();
const emit = defineEmits<{ go: [id: string] }>();
const active = ref("");

// a loop, not Math.min(...): a spread of very many headings overflows the stack
const minLevel = computed(() => props.headings.reduce((m, h) => Math.min(m, h.level), 6));
const items = computed(() => props.headings.filter((h) => h.level <= minLevel.value + 2));
const minutes = computed(() => Math.max(1, Math.round(props.words / 230)));

// the outline's heading elements, read in one pass and kept until the list or
// the document changes (a render replaces the elements, disconnecting them)
let cache: { sc: HTMLElement; items: Heading[]; list: { id: string; el: Element }[] } | null = null;
function headingEls(sc: HTMLElement): { id: string; el: Element }[] {
  const c = cache;
  const live =
    c &&
    c.sc === sc &&
    c.items === items.value &&
    (c.list.length === 0 ? items.value.length === 0 : c.list[0]!.el.isConnected && c.list[c.list.length - 1]!.el.isConnected);
  if (live) return c.list;
  const byId = new Map<string, Element>();
  for (const el of Array.from(sc.querySelectorAll("[id]"))) if (!byId.has(el.id)) byId.set(el.id, el);
  const list: { id: string; el: Element }[] = [];
  for (const h of items.value) {
    const el = byId.get(h.id);
    if (el) list.push({ id: h.id, el });
  }
  cache = { sc, items: items.value, list };
  return list;
}

let frame = 0;
function update() {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(() => {
    const sc = props.scroller;
    if (!sc) return;
    const top = sc.getBoundingClientRect().top + 100;
    // headings are in document order, so the current one is found by binary
    // search: measuring every heading above the fold on each scroll frame
    // stalled long documents (100k headings)
    const list = headingEls(sc);
    let current = items.value[0]?.id ?? "";
    let lo = 0;
    let hi = list.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid]!.el.getBoundingClientRect().top <= top) {
        current = list[mid]!.id;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    // at the very bottom, the last heading is the one being read
    if (sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 4 && items.value.length) current = items.value[items.value.length - 1]!.id;
    active.value = current;
  });
}

let bound: HTMLElement | null = null;
watch(
  () => [props.scroller, props.version] as const,
  () => {
    bound?.removeEventListener("scroll", update);
    bound = props.scroller;
    bound?.addEventListener("scroll", update, { passive: true });
    setTimeout(update, 50);
  },
  { immediate: true },
);
onBeforeUnmount(() => bound?.removeEventListener("scroll", update));
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <div class="flex items-baseline justify-between px-4 pt-4 pb-2">
      <span class="pane-title">On this page</span>
      <span class="text-muted text-[12px]">{{ minutes }} min · {{ words.toLocaleString() }} words</span>
    </div>
    <nav class="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-4" aria-label="Table of contents">
      <a
        v-for="h in items"
        :key="h.id"
        :href="`#${h.id}`"
        class="toc-link"
        :class="{ active: active === h.id }"
        :style="{ paddingLeft: 10 + (h.level - minLevel) * 12 + 'px' }"
        @click.prevent="emit('go', h.id)"
        >{{ h.text || "(untitled)" }}</a
      >
      <p v-if="items.length === 0" class="text-muted px-3 py-2 text-[13px]">No headings in this document.</p>
    </nav>
  </div>
</template>

<style scoped>
.toc-link {
  display: block;
  padding-top: 4px;
  padding-bottom: 4px;
  padding-right: 8px;
  border-left: 2px solid transparent;
  font-size: 13px;
  line-height: 1.35;
  color: var(--muted);
  overflow: hidden;
  text-overflow: ellipsis;
}
.toc-link:hover {
  color: var(--ink);
}
.toc-link.active {
  color: var(--ink);
  border-left-color: var(--accent);
  font-weight: 500;
}
</style>
