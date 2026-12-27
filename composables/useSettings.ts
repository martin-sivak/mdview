// Viewer settings, kept in localStorage (no cookies).
import { reactive, watch, computed } from "vue";
import { PROFILES, type Feature, type FeatureSet, type ProfileId } from "~/utils/md/parser";
import { compileStyles, mergeStyles, presetById, type StyleMap } from "~/utils/md/styles";

export interface Settings {
  profile: ProfileId;
  /** Per-feature changes on top of the profile */
  featureOverrides: Partial<Record<Feature, boolean>>;
  preset: string;
  styles: StyleMap;
  remoteImages: boolean;
  showTree: boolean;
  showOutline: boolean;
  /** Editor and preview side by side when editing */
  editLayout: "split" | "editor";
  syncScroll: boolean;
}

const KEY = "mdview.settings.v1";

const DEFAULTS: Settings = {
  profile: "everything",
  featureOverrides: {},
  preset: "mdview",
  styles: {},
  remoteImages: true,
  showTree: true,
  showOutline: true,
  editLayout: "split",
  syncScroll: true,
};

function load(): Settings {
  if (typeof localStorage === "undefined") return structuredClone(DEFAULTS);
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return structuredClone(DEFAULTS);
    const data = JSON.parse(raw) as Partial<Settings>;
    const s = { ...structuredClone(DEFAULTS), ...data };
    if (!(s.profile in PROFILES)) s.profile = DEFAULTS.profile;
    return s;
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
        try {
          localStorage.setItem(KEY, JSON.stringify(state));
        } catch {
          /* storage full or disabled: settings just do not persist */
        }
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
