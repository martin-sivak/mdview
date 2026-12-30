<script setup lang="ts">
// The workspace's name, as a menu: switch to another workspace, start a new
// one, rename or delete this one. In the header (after "mdview /") and at the
// top of the file list.
import { computed, onMounted, ref, watch } from "vue";
import { displayName, formatBytes } from "~/utils/md/registry";

const props = withDefaults(defineProps<{ block?: boolean; align?: "left" | "right" }>(), { block: false, align: "left" });
const emit = defineEmits<{ switch: [id: string]; new: []; rename: []; delete: [] }>();
const ws = useWorkspace();

const list = computed(() => ws.workspaces.value);
const listed = computed(() => list.value.some((e) => e.id === ws.slot.value));
const canDelete = computed(() => listed.value || ws.files.value.size > 0);
const describe = (n: number, size: number) => (n ? `${n} file${n === 1 ? "" : "s"} · ${formatBytes(size)}` : "Empty");

// what this site keeps in the browser, all workspaces together (where the browser can tell)
const usage = ref("");
async function measure() {
  try {
    const e = await navigator.storage?.estimate?.();
    usage.value = e?.usage ? `${formatBytes(e.usage)} stored in this browser` : "";
  } catch {
    usage.value = "";
  }
}
onMounted(measure);
watch(list, measure);
</script>

<template>
  <UiMenu :block="props.block" :align="props.align" :label="`Workspace: ${ws.workspaceName.value}. Switch, rename or delete`" data-workspace-menu>
    <template #trigger>
      <span class="min-w-0 truncate" :class="props.block ? 'text-muted text-[12.5px]' : 'text-ink text-[13px] font-medium'">{{ ws.workspaceName.value }}</span>
      <Icon name="chevron" :size="14" class="text-muted flex-none rotate-90" />
    </template>
    <div class="menu-label">Workspaces</div>
    <div class="ws-list scroll-thin" role="group" aria-label="Workspaces">
      <button
        v-for="e in list"
        :key="e.id"
        class="menu-item"
        role="menuitemradio"
        :aria-checked="e.id === ws.slot.value"
        @click="e.id !== ws.slot.value && emit('switch', e.id)"
      >
        <Icon :name="e.id === ws.slot.value ? 'check' : 'folder'" :class="e.id === ws.slot.value ? '' : 'text-muted'" />
        <span class="min-w-0 flex-1 text-left">
          <span class="block truncate">{{ displayName(e) }}</span>
          <span class="text-muted block text-[11.5px]">{{ describe(e.files, e.size) }}</span>
        </span>
      </button>
      <!-- a new workspace is listed once something is opened in it: until then it is shown here -->
      <button v-if="!listed" class="menu-item" role="menuitemradio" aria-checked="true">
        <Icon name="check" />
        <span class="min-w-0 flex-1 text-left">
          <span class="block truncate">{{ ws.workspaceName.value }}</span>
          <span class="text-muted block text-[11.5px]">{{ ws.files.value.size ? "Not saved" : "Empty" }}</span>
        </span>
      </button>
    </div>
    <div class="menu-sep" />
    <button class="menu-item" role="menuitem" :disabled="ws.storageBlocked.value" @click="emit('new')"><Icon name="plus" />New workspace</button>
    <button class="menu-item" role="menuitem" :disabled="ws.storageBlocked.value" @click="emit('rename')"><Icon name="edit" />Rename…</button>
    <button class="menu-item" role="menuitem" :disabled="!canDelete" @click="emit('delete')"><Icon name="trash" />Delete workspace</button>
    <p v-if="usage" class="text-muted px-3 pt-1.5 pb-1 text-[11.5px]">{{ usage }}</p>
    <p v-if="ws.storageBlocked.value" class="text-muted max-w-[240px] px-3 pt-1.5 pb-1 text-[11.5px] leading-snug">
      This browser is blocking storage, so only one workspace can be open, for this visit.
    </p>
  </UiMenu>
</template>

<style scoped>
.ws-list {
  max-height: min(50vh, 320px);
  overflow-y: auto;
}
.ws-list .menu-item {
  align-items: flex-start;
}
.menu-item:disabled {
  opacity: 0.45;
  cursor: default;
}
</style>
