// Which workspace this tab shows, and the list of workspaces (kept in step
// with other tabs). The storage rules are in utils/md/registry.ts.
import { computed, ref } from "vue";
import { initialSlot, MAIN, readRegistry, REGISTRY_KEY, registryStored, rememberSlot, removeEntry, upsertEntry, type WsEntry } from "../utils/md/registry";

const client = typeof window !== "undefined";
/** The slot this tab shows (useWorkspace switches it) */
export const activeSlot = ref(client ? initialSlot() : MAIN);
/** All workspaces, most recently used first */
export const wsEntries = ref<WsEntry[]>(client ? readRegistry() : []);

/** Whether the workspace shown may be added to the list (useWorkspace sets it: not from a tab out of date) */
export const listGuard = { allow: () => true };

/** The list could not be written to localStorage (full): it lasts for this visit only */
export const listUnsaved = ref(false);

if (client) {
  // this tab's own from the start: a reload comes back here even after another tab switched elsewhere
  rememberSlot(activeSlot.value);
  // another tab added, renamed or deleted one
  window.addEventListener("storage", (e) => {
    if (e.key === REGISTRY_KEY || e.key === null) wsEntries.value = readRegistry();
  });
}

export function updateEntry(id: string, patch: Partial<Omit<WsEntry, "id">>) {
  wsEntries.value = upsertEntry(id, patch);
  listUnsaved.value = !registryStored;
}
export function deleteEntry(id: string) {
  wsEntries.value = removeEntry(id);
  listUnsaved.value = !registryStored;
}

export function useRegistry() {
  const activeEntry = computed(() => wsEntries.value.find((e) => e.id === activeSlot.value));
  return { activeSlot, entries: wsEntries, activeEntry };
}
