// Viewer settings, kept in localStorage (no cookies): global ones, and any a
// workspace sets for itself on top of them (kept in its entry of the
// workspace list, utils/md/registry). The app reads and writes `settings`,
// what applies to the workspace shown; the Settings panel edits `panel`,
// either the global settings or this workspace's, by `scope`.
import { computed, reactive, ref, watch } from "vue";
import { PROFILES, type FeatureSet } from "../utils/md/parser";
import { compileStyles, mergeStyles, presetById } from "../utils/md/styles";
import { DEFAULTS, sanitizeSettings, type Settings } from "../utils/md/settings";
import { clone, effectiveSettings, SETTING_GROUPS, type SettingsOverride } from "../utils/md/registry";
import { lsGet, lsSet } from "../utils/md/storage";
import { activeSlot, listGuard, updateEntry, wsEntries } from "./useRegistry";

export type { Settings };
export type SettingsScope = "global" | "workspace";

const KEY = "mdview.settings.v1";

function load(): Settings {
  try {
    // lsGet never throws: with site data blocked even `typeof localStorage` did, at start-up
    const raw = lsGet(KEY);
    if (!raw) return clone(DEFAULTS);
    return sanitizeSettings(JSON.parse(raw));
  } catch {
    return clone(DEFAULTS);
  }
}

type Field = keyof Settings;
type Loose = Record<string, unknown>;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const groupOf = (k: Field) => SETTING_GROUPS.find((g) => g.includes(k))!;

const global = reactive<Settings>(load());
const overrides = (): SettingsOverride => wsEntries.value.find((e) => e.id === activeSlot.value)?.settings ?? {};
const owns = (o: SettingsOverride, g: Field[]) => g.every((k) => k in o);

/** What applies to the workspace shown: read (and written) by the whole app */
const state = reactive<Settings>(effectiveSettings(global, overrides()));
/** The panel edits this workspace's settings while it has any of its own, else the global ones */
const scope = ref<SettingsScope>(Object.keys(overrides()).length ? "workspace" : "global");
/** What the Settings panel shows and edits: the global settings, or this workspace's */
const panel = reactive<Settings>(scope.value === "global" ? clone(global) : effectiveSettings(global, overrides()));

let syncing = false;
/** Put `from`'s fields into `to`, only those that differ (each assignment re-renders what reads it) */
function assign(to: Settings, from: Settings) {
  for (const k of Object.keys(from) as Field[]) if (!same(to[k], from[k])) (to as unknown as Loose)[k] = clone(from[k]);
}
/** Bring `state` and `panel` in line with the global settings and this workspace's own */
function apply() {
  syncing = true;
  try {
    const eff = effectiveSettings(global, overrides());
    assign(state, eff);
    assign(panel, scope.value === "global" ? global : eff);
  } finally {
    syncing = false;
  }
}

function saveGlobal() {
  // storage full or blocked: settings last for this visit only
  lsSet(KEY, JSON.stringify(global));
}
function saveOverrides(o: SettingsOverride) {
  // (settings of its own list a new workspace; none to drop leave the list as it is)
  const listed = wsEntries.value.some((e) => e.id === activeSlot.value);
  // (not from a tab showing a workspace another tab deleted: it would list it again, empty)
  if (listed || (Object.keys(o).length && listGuard.allow())) updateEntry(activeSlot.value, { settings: o });
}

/** Groups of fields where `obj` differs from `base` (a preset goes with its styles, a flavour with its changes) */
function changedGroups(obj: Settings, base: Settings): Field[][] {
  return SETTING_GROUPS.filter((g) => g.some((k) => !same(obj[k], base[k])));
}

/**
 * A change made anywhere in the app (the file list toggle, say) goes where
 * that setting comes from: this workspace's own, when it has one, else the
 * global settings.
 */
function fromApp() {
  if (syncing) return;
  const o = { ...overrides() };
  const changed = changedGroups(state, effectiveSettings(global, o));
  if (!changed.length) return;
  let own = false;
  let glob = false;
  for (const g of changed) {
    const into = owns(o, g) ? (o as Loose) : (global as unknown as Loose);
    if (owns(o, g)) own = true;
    else glob = true;
    for (const k of g) into[k] = clone(state[k]);
  }
  if (glob) saveGlobal();
  if (own) saveOverrides(o);
  apply();
}

/**
 * A change in the Settings panel: to the global settings, or as this
 * workspace's own. One set back to what the global settings say is no longer
 * the workspace's own: it follows the global settings again.
 */
function fromPanel() {
  if (syncing) return;
  if (scope.value === "global") {
    const changed = changedGroups(panel, global);
    if (!changed.length) return;
    for (const g of changed) for (const k of g) (global as unknown as Loose)[k] = clone(panel[k]);
    saveGlobal();
  } else {
    const o = { ...overrides() };
    const changed = changedGroups(panel, effectiveSettings(global, o));
    if (!changed.length) return;
    for (const g of changed) {
      if (g.every((k) => same(panel[k], global[k]))) for (const k of g) delete o[k];
      else for (const k of g) (o as Loose)[k] = clone(panel[k]);
    }
    saveOverrides(o);
  }
  apply();
}

let watching = false;
function startWatching() {
  if (watching || typeof window === "undefined") return;
  watching = true;
  watch(state, fromApp, { deep: true, flush: "sync" });
  watch(panel, fromPanel, { deep: true, flush: "sync" });
  // another workspace shown, or its own settings changed (another tab, an undone delete)
  watch(
    () => [activeSlot.value, JSON.stringify(overrides())] as const,
    ([slot], old) => {
      if (old && slot !== old[0]) scope.value = Object.keys(overrides()).length ? "workspace" : "global";
      apply();
    },
  );
  watch(scope, apply);
  // the global settings changed in another tab
  window.addEventListener("storage", (e) => {
    if (e.key !== KEY && e.key !== null) return;
    Object.assign(global, load());
    apply();
  });
}

export function useSettings() {
  startWatching();
  const features = computed<FeatureSet>(() => ({ ...PROFILES[state.profile].features, ...state.featureOverrides }));
  const mergedStyles = computed(() => mergeStyles(presetById(state.preset).styles, state.styles));
  const css = computed(() => compileStyles(mergedStyles.value));
  const panelFeatures = computed<FeatureSet>(() => ({ ...PROFILES[panel.profile].features, ...panel.featureOverrides }));
  const panelStyles = computed(() => mergeStyles(presetById(panel.preset).styles, panel.styles));
  /** Whether this workspace has its own value for a setting (with the setting it goes with) */
  const isOwn = (k: Field) => owns(overrides(), groupOf(k));
  /** How many settings this workspace has of its own */
  const ownCount = computed(() => SETTING_GROUPS.filter((g) => owns(overrides(), g)).length);
  /** This workspace follows the global settings again for this setting */
  function useGlobal(k: Field) {
    const o = { ...overrides() };
    for (const f of groupOf(k)) delete o[f];
    saveOverrides(o);
    apply();
  }
  function useGlobalAll() {
    saveOverrides({});
    apply();
  }
  return { settings: state, panel, scope, features, mergedStyles, css, panelFeatures, panelStyles, isOwn, ownCount, useGlobal, useGlobalAll };
}
