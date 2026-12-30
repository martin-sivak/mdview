<script setup lang="ts">
// Name the workspace shown. Empty: its name follows what is opened in it again.
import { nextTick, ref, watch } from "vue";

const props = defineProps<{ open: boolean; name: string; auto: boolean }>();
const emit = defineEmits<{ close: []; save: [name: string] }>();

const dlg = ref<HTMLDialogElement | null>(null);
const field = ref<HTMLInputElement | null>(null);
const value = ref("");
let opener: HTMLElement | null = null;

watch(
  () => props.open,
  async (o) => {
    if (o) {
      value.value = props.name;
      opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
      if (!dlg.value?.open) dlg.value?.showModal();
      await nextTick();
      field.value?.focus();
      field.value?.select();
    } else {
      if (dlg.value?.open) dlg.value.close();
      await nextTick();
      // the menu item that opened it is gone: back to the workspace menu
      const target = opener?.isConnected && opener.offsetParent !== null ? opener : document.querySelector<HTMLElement>("[data-workspace-menu] [data-trigger]");
      opener = null;
      target?.focus();
    }
  },
);

function submit() {
  emit("save", value.value);
}
</script>

<template>
  <dialog ref="dlg" class="dlg" aria-labelledby="rename-title" @close="emit('close')">
    <form method="dialog" class="p-5" @submit.prevent="submit">
      <div class="mb-4 flex items-start justify-between gap-4">
        <div>
          <h2 id="rename-title" class="text-[17px] font-medium">Rename workspace</h2>
          <p class="text-muted mt-1 text-[13.5px] leading-snug">Leave it empty to name it after what is opened in it.</p>
        </div>
        <button type="button" class="btn btn-icon" aria-label="Close" @click="emit('close')"><Icon name="x" /></button>
      </div>
      <input ref="field" v-model="value" class="field h-10 text-[14px]" maxlength="200" aria-label="Workspace name" placeholder="Workspace name" />
      <div class="mt-5 flex justify-end gap-2">
        <button type="button" class="btn" @click="emit('close')">Cancel</button>
        <button type="submit" class="btn btn-solid">Rename</button>
      </div>
    </form>
  </dialog>
</template>
