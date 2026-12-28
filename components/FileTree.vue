<script setup lang="ts">
// Folder tree of the workspace. Markdown files open; images open in the
// lightbox; other files download.
import { computed, nextTick, ref, watch } from "vue";
import { isImage, isMarkdown } from "~/utils/md/paths";
import type { TreeNode } from "./TreeBranch.vue";

const props = defineProps<{ paths: string[]; current: string | null; dirty: Set<string> }>();
const emit = defineEmits<{ open: [path: string]; remove: [path: string] }>();

type Node = TreeNode;

const filter = ref("");
const collapsed = ref(new Set<string>());
const showAll = ref(false);

const visiblePaths = computed(() => {
  const q = filter.value.trim().toLowerCase();
  return props.paths.filter((p) => (showAll.value || isMarkdown(p) || isImage(p)) && (!q || p.toLowerCase().includes(q)));
});

const tree = computed<Node[]>(() => {
  const root: Node = { name: "", path: "", folder: true, children: [] };
  for (const p of visiblePaths.value) {
    const parts = p.split("/");
    let node = root;
    parts.forEach((part, i) => {
      const path = parts.slice(0, i + 1).join("/");
      const isLeaf = i === parts.length - 1;
      let child = node.children.find((c) => c.name === part && c.folder === !isLeaf);
      if (!child) {
        child = { name: part, path, folder: !isLeaf, children: [] };
        node.children.push(child);
      }
      node = child;
    });
  }
  return root.children;
});

interface Row {
  node: Node;
  depth: number;
}
const rows = computed<Row[]>(() => {
  const out: Row[] = [];
  const q = !!filter.value.trim();
  const walk = (nodes: Node[], depth: number) => {
    for (const n of nodes) {
      out.push({ node: n, depth });
      if (n.folder && (q || !collapsed.value.has(n.path))) walk(n.children, depth + 1);
    }
  };
  walk(tree.value, 0);
  return out;
});

function toggle(path: string) {
  const s = new Set(collapsed.value);
  if (s.has(path)) s.delete(path);
  else s.add(path);
  collapsed.value = s;
}

// reveal the current file when it changes
watch(
  () => props.current,
  (p) => {
    if (!p) return;
    const s = new Set(collapsed.value);
    const parts = p.split("/");
    for (let i = 1; i < parts.length; i++) s.delete(parts.slice(0, i).join("/"));
    collapsed.value = s;
  },
);

const isOpen = (path: string) => !!filter.value.trim() || !collapsed.value.has(path);

// Removing a row removes the focused × with it. Once the file is really gone
// (a cancelled confirm leaves it, and focus stays on ×), focus moves to the
// row now in its place, the one before it if it was last, or the filter
// field when the list is empty.
const filterInput = ref<HTMLInputElement | null>(null);
const listBox = ref<HTMLElement | null>(null);
const rowButtons = () => Array.from(listBox.value?.querySelectorAll<HTMLButtonElement>("button.row-main") ?? []);
async function remove(path: string) {
  const index = rowButtons().findIndex((b) => b.dataset.path === path);
  emit("remove", path);
  // the new file list reaches this component on the next render
  await nextTick();
  if (props.paths.includes(path)) return; // cancelled: focus is still on ×
  const rows = rowButtons();
  const target = rows[Math.min(Math.max(index, 0), rows.length - 1)] ?? filterInput.value ?? listBox.value;
  target?.focus();
}

const hiddenCount = computed(() => props.paths.filter((p) => !isMarkdown(p) && !isImage(p)).length);
const mdCount = computed(() => props.paths.filter(isMarkdown).length);
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <div class="px-3 pt-3 pb-2">
      <!-- Esc in a search field clears it natively without an input event, so
           v-model missed it (on phones the same Esc also closes the drawer):
           the model is cleared explicitly, and the "search" event catches the
           browser's own clear button -->
      <input
        ref="filterInput"
        v-model="filter"
        @keydown.esc="filter = ''"
        @search="filter = ($event.target as HTMLInputElement).value"
        class="field h-[30px] text-[13px]"
        type="search"
        placeholder="Filter files"
        aria-label="Filter files"
      />
    </div>
    <!-- Nested lists of buttons (TreeBranch): the folder structure is in the
         semantics, without tree roles that would promise arrow-key navigation.
         The surrounding <aside> is the "Files" landmark. -->
    <div ref="listBox" tabindex="-1" class="scroll-thin outline-none min-h-0 flex-1 overflow-y-auto px-2 pb-3">
      <TreeBranch
        class="text-[13.5px]"
        label="Workspace files"
        :nodes="tree"
        :depth="0"
        :current="current"
        :dirty="dirty"
        :is-open="isOpen"
        @toggle="toggle"
        @open="(p: string) => emit('open', p)"
        @remove="remove"
      />
      <p v-if="rows.length === 0" class="text-muted px-3 py-4 text-[13px]">No files match.</p>
    </div>
    <div class="border-line text-muted flex items-center justify-between gap-2 border-t px-4 py-2 text-[12px]">
      <span>{{ mdCount }} document{{ mdCount === 1 ? "" : "s" }}</span>
      <button v-if="hiddenCount" type="button" class="ul" @click="showAll = !showAll">{{ showAll ? "Hide" : "Show" }} {{ hiddenCount }} other</button>
    </div>
  </div>
</template>
