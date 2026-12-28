<script lang="ts">
export interface TreeNode {
  name: string;
  path: string;
  folder: boolean;
  children: TreeNode[];
}
</script>

<script setup lang="ts">
// One folder level of the file list, as a nested <ul>, so the folder
// structure is in the semantics as well as in the indentation. Recursive:
// a folder button is followed by its own list.
import { isImage, isMarkdown } from "~/utils/md/paths";

defineProps<{ nodes: TreeNode[]; depth: number; current: string | null; dirty: Set<string>; isOpen: (path: string) => boolean; label?: string }>();
const emit = defineEmits<{ toggle: [path: string]; open: [path: string]; remove: [path: string] }>();
</script>

<template>
  <ul :aria-label="label">
    <li v-for="n in nodes" :key="n.path + (n.folder ? '/' : '')">
      <!-- the row and its remove button are siblings: a button inside a button is invalid and unreachable by Tab -->
      <div class="tree-row" :class="{ active: n.path === current, muted: !n.folder && !isMarkdown(n.path) }">
        <button
          type="button"
          class="row-main"
          :data-path="n.path"
          :style="{ paddingLeft: 8 + depth * 14 + 'px' }"
          :title="n.path"
          :aria-expanded="n.folder ? isOpen(n.path) : undefined"
          :aria-current="n.path === current ? 'page' : undefined"
          @click="n.folder ? emit('toggle', n.path) : emit('open', n.path)"
        >
          <Icon v-if="n.folder" :name="isOpen(n.path) ? 'folderOpen' : 'folder'" :size="15" class="text-muted" />
          <Icon v-else :name="isMarkdown(n.path) ? 'md' : isImage(n.path) ? 'image' : 'file'" :size="15" class="text-muted" />
          <span class="min-w-0 flex-1 truncate text-left">{{ n.name }}</span>
          <span v-if="dirty.has(n.path)" class="dirty-dot" title="Edited, not downloaded yet"><span class="sr-only">(edited)</span></span>
        </button>
        <button
          v-if="!n.folder"
          type="button"
          class="remove"
          :aria-label="`Remove ${n.name} from the workspace`"
          title="Remove from workspace"
          @click="emit('remove', n.path)"
        >
          <Icon name="x" :size="13" />
        </button>
      </div>
      <TreeBranch
        v-if="n.folder && isOpen(n.path)"
        :nodes="n.children"
        :depth="depth + 1"
        :current="current"
        :dirty="dirty"
        :is-open="isOpen"
        @toggle="(p: string) => emit('toggle', p)"
        @open="(p: string) => emit('open', p)"
        @remove="(p: string) => emit('remove', p)"
      />
    </li>
  </ul>
</template>

<style scoped>
.tree-row {
  display: flex;
  width: 100%;
  align-items: center;
  height: 29px;
  padding-right: 6px;
  border-radius: 6px;
  color: var(--body);
}
.row-main {
  display: flex;
  flex: 1;
  min-width: 0;
  height: 100%;
  align-items: center;
  gap: 7px;
  padding-right: 4px;
  border-radius: 6px;
  color: inherit;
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
  /* opacity, not display: none, so Tab can still reach it */
  display: inline-flex;
  flex: none;
  opacity: 0;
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
/* shown on hover and whenever the row or the button has keyboard focus */
.tree-row:hover .remove,
.tree-row:focus-within .remove {
  opacity: 1;
}
/* touch screens have no hover: keep it visible rather than an invisible tap target */
@media (hover: none) {
  .remove {
    opacity: 0.7;
  }
}
</style>
