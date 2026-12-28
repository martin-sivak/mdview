<script setup lang="ts">
// ⌘K: jump to a file by name, or search the text of every document.
import { computed, nextTick, ref, watch } from "vue";
import { basename } from "~/utils/md/paths";

const props = defineProps<{ open: boolean; paths: string[]; textOf: (p: string) => string }>();
const emit = defineEmits<{ close: []; pick: [path: string, line: number | null, query: string] }>();

const q = ref("");
const sel = ref(0);
const input = ref<HTMLInputElement | null>(null);
const dlg = ref<HTMLDialogElement | null>(null);
const listId = useId();

watch(
  () => props.open,
  async (o) => {
    if (o) {
      q.value = "";
      sel.value = 0;
      dlg.value?.showModal();
      await nextTick();
      input.value?.focus();
    } else dlg.value?.close();
  },
);

interface Hit {
  path: string;
  line: number | null;
  before: string;
  match: string;
  after: string;
}

function score(name: string, query: string): number {
  const n = name.toLowerCase();
  if (n.startsWith(query)) return 3;
  if (n.includes(query)) return 2;
  // letters in order
  let i = 0;
  for (const c of n) if (c === query[i]) i++;
  return i === query.length ? 1 : 0;
}

const results = computed<Hit[]>(() => {
  const query = q.value.trim().toLowerCase();
  if (!query) return props.paths.slice(0, 12).map((path) => ({ path, line: null, before: "", match: "", after: "" }));
  const files = props.paths
    .map((p) => ({ p, s: score(basename(p), query) || (p.toLowerCase().includes(query) ? 1 : 0) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, 8)
    .map(({ p }) => ({ path: p, line: null, before: "", match: "", after: "" }));
  const hits: Hit[] = [];
  if (query.length >= 2) {
    for (const p of props.paths) {
      const lines = props.textOf(p).split("\n");
      let n = 0;
      for (let i = 0; i < lines.length && n < 3; i++) {
        const idx = lines[i]!.toLowerCase().indexOf(query);
        if (idx < 0) continue;
        n++;
        const l = lines[i]!;
        const start = Math.max(0, idx - 40);
        hits.push({
          path: p,
          line: i,
          before: (start > 0 ? "…" : "") + l.slice(start, idx),
          match: l.slice(idx, idx + query.length),
          after: l.slice(idx + query.length, idx + query.length + 80),
        });
        if (hits.length >= 60) break;
      }
      if (hits.length >= 60) break;
    }
  }
  return [...files, ...hits];
});

watch(results, () => (sel.value = 0));

function onKey(e: KeyboardEvent) {
  if (e.key === "ArrowDown") {
    e.preventDefault();
    sel.value = Math.min(sel.value + 1, results.value.length - 1);
    scrollSel();
  } else if (e.key === "ArrowUp") {
    e.preventDefault();
    sel.value = Math.max(sel.value - 1, 0);
    scrollSel();
  } else if (e.key === "Enter" && !e.isComposing) {
    // Without this the same Enter, after the dialog closes and focus returns
    // to the button or tree row that opened it, "clicks" that element too and
    // undoes the jump (or reopens the palette).
    e.preventDefault();
    e.stopPropagation();
    const r = results.value[sel.value];
    if (r) choose(r);
  }
}
function scrollSel() {
  nextTick(() => dlg.value?.querySelector(".hit.sel")?.scrollIntoView({ block: "nearest" }));
}
function choose(r: Hit) {
  emit("pick", r.path, r.line, q.value.trim());
  emit("close");
}
</script>

<template>
  <dialog ref="dlg" class="dlg search" aria-label="Search" @close="emit('close')" @click.self="emit('close')">
    <div class="border-line flex items-center gap-2 border-b px-4">
      <Icon name="search" class="text-muted" />
      <input
        ref="input"
        v-model="q"
        class="h-12 flex-1 bg-transparent text-[15px] outline-none"
        placeholder="Search files and text"
        aria-label="Search files and text"
        role="combobox"
        aria-autocomplete="list"
        :aria-expanded="results.length > 0"
        :aria-controls="listId"
        :aria-activedescendant="results.length ? `${listId}-${sel}` : undefined"
        @keydown="onKey"
      />
      <span class="kbd">esc</span>
    </div>
    <!-- a combobox's options are the list items themselves (no buttons inside):
         focus stays in the input and aria-activedescendant names the highlighted one -->
    <ul :id="listId" class="scroll-thin max-h-[min(60vh,480px)] overflow-y-auto p-1.5" role="listbox" aria-label="Results">
      <li
        v-for="(r, i) in results"
        :id="`${listId}-${i}`"
        :key="r.path + ':' + r.line + ':' + i"
        role="option"
        class="hit"
        :class="{ sel: i === sel }"
        :aria-selected="i === sel"
        @click="choose(r)"
        @mousemove="sel = i"
      >
        <Icon :name="r.line === null ? 'md' : 'search'" :size="15" class="text-muted mt-0.5" />
        <span class="min-w-0 flex-1">
          <span class="block truncate text-[13.5px]"
            >{{ r.line === null ? basename(r.path) : r.path }}<span v-if="r.line !== null" class="text-muted"> · line {{ r.line + 1 }}</span></span
          >
          <span v-if="r.line === null" class="text-muted block truncate text-[12px]">{{ r.path }}</span>
          <span v-else class="text-body block truncate text-[12.5px]"
            >{{ r.before }}<mark>{{ r.match }}</mark
            >{{ r.after }}</span
          >
        </span>
      </li>
    </ul>
    <p v-if="results.length === 0" class="text-muted px-3 pb-6 pt-4 text-center text-[13px]" role="status">Nothing found</p>
  </dialog>
</template>

<style scoped>
.search {
  margin-top: 12vh;
  width: min(640px, calc(100vw - 32px));
}
.hit {
  cursor: pointer;
  display: flex;
  width: 100%;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  text-align: left;
}
.hit.sel {
  background: var(--chip-on);
}
mark {
  background: color-mix(in srgb, var(--accent) 25%, transparent);
  color: inherit;
  border-radius: 2px;
}
</style>
