<script setup lang="ts">
// Beside a setting in the Settings panel: whether this workspace has its own
// value for it, and a way back to the value all workspaces share.
import type { Settings } from "~/utils/md/settings";

const props = defineProps<{ field: keyof Settings }>();
const { scope, isOwn, useGlobal } = useSettings();
</script>

<template>
  <span v-if="isOwn(props.field)" class="own-wrap inline-flex items-center gap-1.5 text-[11.5px] font-normal tracking-normal normal-case">
    <template v-if="scope === 'workspace'">
      <span class="own">This workspace</span>
      <button type="button" class="ul text-muted" @click="useGlobal(props.field)">Use default</button>
    </template>
    <span v-else class="text-muted" title="This workspace has its own value for this setting, which applies instead">Own value in this workspace</span>
  </span>
</template>

<style scoped>
/* not the monospace of the section title it sits in */
.own-wrap {
  font-family: var(--font-sans);
}
.own {
  padding: 0 6px;
  border-radius: 999px;
  background: var(--chip-on);
  color: var(--ink);
  line-height: 18px;
}
</style>
