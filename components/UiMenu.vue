<script setup lang="ts">
// Dropdown menu: a trigger slot and a panel that closes on outside click,
// Escape or choosing an item.
import { onBeforeUnmount, ref, watch, nextTick } from "vue";

// block: the trigger fills its row (the workspace name in the file list)
const props = withDefaults(defineProps<{ align?: "left" | "right"; label: string; block?: boolean }>(), { align: "left", block: false });
const open = ref(false);
const root = ref<HTMLElement | null>(null);
const panel = ref<HTMLElement | null>(null);

function onDoc(e: Event) {
  if (root.value && !root.value.contains(e.target as Node)) open.value = false;
}
function onKey(e: KeyboardEvent) {
  if (!open.value) return;
  if (e.key === "Escape") {
    // this Esc is the menu's: nothing underneath (the Settings panel, the
    // drawer) should close with it
    e.preventDefault();
    e.stopPropagation();
    open.value = false;
    (root.value?.querySelector("[data-trigger]") as HTMLElement | null)?.focus();
  }
  if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
    e.preventDefault();
    const items = Array.from(panel.value?.querySelectorAll<HTMLElement>(".menu-item:not(:disabled)") ?? []);
    const i = items.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === "Home" ? 0 : e.key === "End" ? items.length - 1 : e.key === "ArrowDown" ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
    items[next]?.focus();
  }
}
watch(open, async (v) => {
  if (v) {
    document.addEventListener("pointerdown", onDoc);
    document.addEventListener("keydown", onKey);
    await nextTick();
    panel.value?.querySelector<HTMLElement>(".menu-item")?.focus();
  } else {
    document.removeEventListener("pointerdown", onDoc);
    document.removeEventListener("keydown", onKey);
  }
});
onBeforeUnmount(() => {
  document.removeEventListener("pointerdown", onDoc);
  document.removeEventListener("keydown", onKey);
});
function close() {
  open.value = false;
}
// Tab out of an open menu closes it: left open, it covered the control that
// now has focus (the workspace menu sits over the file filter)
function onFocusOut(e: FocusEvent) {
  const to = e.relatedTarget as Node | null;
  if (open.value && to && root.value && !root.value.contains(to)) open.value = false;
}
// Choosing an item removes it, and focus fell to <body>. Give it back to the
// trigger, unless the action moved it somewhere on purpose (a dialog's field).
// A timeout lets dialogs opened by the action take focus first.
function chose() {
  close();
  setTimeout(() => {
    const a = document.activeElement;
    if (!a || a === document.body) (root.value?.querySelector("[data-trigger]") as HTMLElement | null)?.focus();
  }, 0);
}
</script>

<template>
  <div ref="root" class="relative min-w-0" @focusout="onFocusOut">
    <button
      type="button"
      data-trigger
      class="btn max-w-full min-w-0"
      :class="{ 'w-full justify-between': props.block }"
      :aria-expanded="open"
      aria-haspopup="menu"
      :aria-label="props.label"
      :title="props.label"
      @click="open = !open"
    >
      <slot name="trigger" />
    </button>
    <div v-if="open" ref="panel" class="menu mt-1" :class="props.align === 'right' ? 'right-0' : 'left-0'" role="menu" @click="chose">
      <slot :close="close" />
    </div>
  </div>
</template>
