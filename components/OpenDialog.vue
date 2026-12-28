<script setup lang="ts">
// Open from a link, or paste Markdown text.
import { nextTick, ref, watch } from "vue";

const props = defineProps<{ mode: "url" | "paste" | null; busy: boolean; progress: string; error: string }>();
const emit = defineEmits<{ close: []; url: [url: string]; paste: [text: string, name: string] }>();

const dlg = ref<HTMLDialogElement | null>(null);
const url = ref("");
const text = ref("");
const name = ref("Pasted.md");
const field = ref<HTMLInputElement | HTMLTextAreaElement | null>(null);

// Where focus goes back to when the dialog closes. Left alone it lands on
// <body>: the menu item that opened the dialog is gone by then.
let opener: HTMLElement | null = null;
function restoreFocus() {
  const target = opener?.isConnected && opener.offsetParent !== null ? opener : document.querySelector<HTMLElement>('[data-tour="open"] [data-trigger]');
  opener = null;
  target?.focus();
}

watch(
  () => props.mode,
  async (m) => {
    if (m) {
      if (!dlg.value?.open) {
        opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
        dlg.value?.showModal();
      }
      await nextTick();
      field.value?.focus();
    } else {
      // Esc has already closed the native dialog by the time mode is cleared
      if (dlg.value?.open) dlg.value.close();
      await nextTick();
      restoreFocus();
    }
  },
);

const EXAMPLES = [
  { label: "A GitHub repository", value: "https://github.com/github/docs/tree/main/content/get-started" },
  { label: "One file on GitHub", value: "https://github.com/markdown-it/markdown-it/blob/master/README.md" },
];

function submit() {
  if (props.mode === "url" && url.value.trim()) emit("url", url.value.trim());
  if (props.mode === "paste" && text.value.trim()) {
    let n = name.value.trim() || "Pasted.md";
    if (!/\.(md|markdown)$/i.test(n)) n += ".md";
    emit("paste", text.value, n);
    text.value = "";
  }
}
</script>

<template>
  <dialog ref="dlg" class="dlg" :aria-label="mode === 'url' ? 'Open from a link' : 'Paste Markdown'" @close="emit('close')">
    <form method="dialog" class="p-5" @submit.prevent="submit">
      <div class="mb-4 flex items-start justify-between gap-4">
        <div>
          <h2 class="text-[17px] font-medium">{{ mode === "url" ? "Open from a link" : "Paste Markdown" }}</h2>
          <p class="text-muted mt-1 text-[13.5px] leading-snug">
            <template v-if="mode === 'url'"
              >A raw .md file, a .zip, a file on GitHub, or a whole GitHub repository or folder. Your browser fetches it directly.</template
            >
            <template v-else>The text opens as a new document in this workspace.</template>
          </p>
        </div>
        <button type="button" class="btn btn-icon" aria-label="Close" @click="emit('close')"><Icon name="x" /></button>
      </div>
      <template v-if="mode === 'url'">
        <input
          ref="field"
          v-model="url"
          class="field h-10 text-[14px]"
          type="url"
          inputmode="url"
          placeholder="https://github.com/owner/repo"
          aria-label="Link"
          :disabled="busy"
        />
        <div class="text-muted mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[12.5px]">
          <span>Try:</span>
          <button v-for="ex in EXAMPLES" :key="ex.value" type="button" class="ul" @click="url = ex.value">{{ ex.label }}</button>
        </div>
      </template>
      <template v-else>
        <textarea
          ref="field"
          v-model="text"
          class="field mono h-56 resize-y py-2 text-[13px] leading-relaxed"
          placeholder="# Paste Markdown here"
          aria-label="Markdown text"
        />
        <input v-model="name" class="field mt-2" aria-label="File name" placeholder="File name" />
      </template>
      <p v-if="error" class="mt-3 text-[13px] text-[var(--c-caution,#cf222e)]" role="alert">{{ error }}</p>
      <p v-else-if="busy" class="text-muted mt-3 text-[13px]" role="status">{{ progress || "Fetching…" }}</p>
      <div class="mt-5 flex justify-end gap-2">
        <button type="button" class="btn" @click="emit('close')">Cancel</button>
        <button type="submit" class="btn btn-solid" :disabled="busy || (mode === 'url' ? !url.trim() : !text.trim())">
          {{ mode === "url" ? "Open" : "Open document" }}
        </button>
      </div>
    </form>
  </dialog>
</template>
