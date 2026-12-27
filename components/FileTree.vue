<script setup lang="ts">
// Folder tree of the workspace. Markdown files open; images open in the
// lightbox; other files download.
import { computed, ref, watch } from "vue";
import { isImage, isMarkdown } from "~/utils/md/paths";

const props = defineProps<{ paths: string[]; current: string | null; dirty: Set<string> }>();
const emit = defineEmits<{ open: [path: string]; remove: [path: string] }>();

interface Node {
  name: string;
  path: string;
  folder: boolean;
  children: Node[];
}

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

const hiddenCount = computed(() => props.paths.filter((p) => !isMarkdown(p) && !isImage(p)).length);
const mdCount = computed(() => props.paths.filter(isMarkdown).length);
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <div class="px-3 pt-3 pb-2">
      <input v-model="filter" class="field h-[30px] text-[13px]" type="search" placeholder="Filter files" aria-label="Filter files" />
    </div>
    <nav class="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-3" aria-label="Files">
      <ul role="tree" class="text-[13.5px]">
        <li v-for="r in rows" :key="r.node.path + (r.node.folder ? '/' : '')" role="treeitem" :aria-expanded="r.node.folder ? !collapsed.has(r.node.path) : undefined" :aria-selected="r.node.path === current">
          <button
            type="button"
            class="tree-row group"
            :class="{ active: r.node.path === current, muted: !r.node.folder && !isMarkdown(r.node.path) }"
            :style="{ paddingLeft: 8 + r.depth * 14 + 'px' }"
            :title="r.node.path"
            @click="r.node.folder ? toggle(r.node.path) : emit('open', r.node.path)"
          >
            <Icon v-if="r.node.folder" :name="collapsed.has(r.node.path) && !filter ? 'folder' : 'folderOpen'" :size="15" class="text-muted" />
            <Icon v-else :name="isMarkdown(r.node.path) ? 'md' : isImage(r.node.path) ? 'image' : 'file'" :size="15" class="text-muted" />
            <span class="min-w-0 flex-1 truncate text-left">{{ r.node.name }}</span>
            <span v-if="dirty.has(r.node.path)" class="dirty-dot" title="Edited, not downloaded yet" />
            <span
              v-if="!r.node.folder"
              role="button"
              tabindex="-1"
              class="remove"
              :aria-label="`Close ${r.node.name}`"
              title="Remove from workspace"
              @click.stop="emit('remove', r.node.path)"
            >
              <Icon name="x" :size="13" />
            </span>
          </button>
        </li>
      </ul>
      <p v-if="rows.length === 0" class="text-muted px-3 py-4 text-[13px]">No files match.</p>
    </nav>
    <div class="border-line text-muted flex items-center justify-between gap-2 border-t px-4 py-2 text-[12px]">
      <span>{{ mdCount }} document{{ mdCount === 1 ? "" : "s" }}</span>
      <button v-if="hiddenCount" type="button" class="ul" @click="showAll = !showAll">{{ showAll ? "Hide" : "Show" }} {{ hiddenCount }} other</button>
    </div>
  </div>
</template>

<style scoped>
.tree-row {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 7px;
  height: 29px;
  padding-right: 6px;
  border-radius: 6px;
  color: var(--body);
}
.tree-row:hover {
  background: var(--chip);
  color: var(--ink);
}
.tree-row.active {
  background: var(--chip-on);
  color: var(--ink);
  font-weight: 500;
}
.tree-row.muted {
  color: var(--muted);
}
.dirty-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--accent);
  flex: none;
}
.remove {
  display: none;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 4px;
  color: var(--muted);
}
.remove:hover {
  background: var(--chip-on);
  color: var(--ink);
}
.tree-row:hover .remove {
  display: inline-flex;
}
</style>
