// Viewer settings, kept in localStorage (no cookies).
import { reactive, watch, computed } from "vue";
import { PROFILES, type FeatureSet } from "../utils/md/parser";
import { compileStyles, mergeStyles, presetById } from "../utils/md/styles";
import { DEFAULTS, sanitizeSettings, type Settings } from "../utils/md/settings";
import { lsGet, lsSet } from "../utils/md/storage";

export type { Settings };

const KEY = "mdview.settings.v1";

function load(): Settings {
  try {
    // lsGet never throws: with site data blocked even `typeof localStorage` did, at start-up
    const raw = lsGet(KEY);
    if (!raw) return structuredClone(DEFAULTS);
    return sanitizeSettings(JSON.parse(raw));
  } catch {
    return structuredClone(DEFAULTS);
  }
}

const state = reactive<Settings>(load());
let watching = false;

export function useSettings() {
  if (!watching && typeof window !== "undefined") {
    watching = true;
    watch(
      state,
      () => {
        // storage full or blocked: settings last for this visit only
        lsSet(KEY, JSON.stringify(state));
      },
      { deep: true },
    );
  }
  const features = computed<FeatureSet>(() => ({ ...PROFILES[state.profile].features, ...state.featureOverrides }));
  const mergedStyles = computed(() => mergeStyles(presetById(state.preset).styles, state.styles));
  const css = computed(() => compileStyles(mergedStyles.value));
  function reset() {
    Object.assign(state, structuredClone(DEFAULTS));
  }
  return { settings: state, features, mergedStyles, css, reset };
}
