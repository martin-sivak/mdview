<script setup lang="ts">
import { ref, watch, nextTick } from "vue";

const props = defineProps<{ src: string | null; alt: string }>();
const emit = defineEmits<{ close: [] }>();
const dlg = ref<HTMLDialogElement | null>(null);
const zoom = ref(false);

watch(
  () => props.src,
  async (s) => {
    await nextTick();
    if (s) {
      zoom.value = false;
      dlg.value?.showModal();
    } else dlg.value?.close();
  },
);
</script>

<template>
  <dialog ref="dlg" class="lightbox" :aria-label="alt || 'Image'" @close="emit('close')" @click="emit('close')">
    <img v-if="src" :src="src" :alt="alt" :class="{ zoom }" referrerpolicy="no-referrer" @click.stop="zoom = !zoom" />
    <p v-if="alt" class="caption">{{ alt }}</p>
    <button type="button" class="btn btn-icon close" aria-label="Close" @click.stop="emit('close')"><Icon name="x" /></button>
  </dialog>
</template>

<style scoped>
.lightbox {
  max-width: 100vw;
  max-height: 100vh;
  width: 100vw;
  height: 100vh;
  margin: 0;
  padding: 32px;
  border: 0;
  background: transparent;
  display: none;
}
.lightbox[open] {
  display: grid;
  place-items: center;
  align-content: center;
  gap: 12px;
  overflow: auto;
}
.lightbox::backdrop {
  background: rgba(8, 10, 11, 0.86);
}
img {
  max-width: min(100%, 1600px);
  max-height: calc(100vh - 110px);
  object-fit: contain;
  border-radius: 6px;
  cursor: zoom-in;
  background: repeating-conic-gradient(#d9d9d9 0 25%, #fff 0 50%) 0 0 / 16px 16px;
}
img.zoom {
  max-width: none;
  max-height: none;
  cursor: zoom-out;
}
.caption {
  color: #e9ece8;
  font-size: 13.5px;
  text-align: center;
}
.close {
  position: fixed;
  top: 14px;
  right: 14px;
  color: #e9ece8;
}
.close:hover {
  background: rgba(255, 255, 255, 0.1);
}
</style>
