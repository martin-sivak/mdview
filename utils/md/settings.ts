// Viewer settings: their shape, defaults and the check applied to what is
// read back from localStorage. Plain TypeScript (no Vue), so it is unit tested.
import { FEATURES, PROFILES, type Feature, type ProfileId } from "./parser";
import type { Prop, StyleMap } from "./styles";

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

export const DEFAULTS: Settings = {
  profile: "everything",
  featureOverrides: {},
  preset: "mdview",
  styles: {},
  // Off by default: a document opened from a shared ?url= link could
  // otherwise use remote images as tracking pixels. A saved choice is kept.
  remoteImages: false,
  showTree: true,
  showOutline: true,
  editLayout: "split",
  syncScroll: true,
};

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/**
 * Check saved settings field by field. localStorage can hold anything (an old
 * version, a hand edit, a bug): one wrong type, such as `"styles": null`, used
 * to blank the whole app, so each field without the expected shape falls back
 * to its own default and the rest is kept.
 */
export function sanitizeSettings(data: unknown): Settings {
  const s = structuredClone(DEFAULTS);
  if (!isRecord(data)) return s;
  if (typeof data.profile === "string" && data.profile in PROFILES) s.profile = data.profile as ProfileId;
  if (isRecord(data.featureOverrides)) {
    for (const [k, v] of Object.entries(data.featureOverrides)) if (k in FEATURES && typeof v === "boolean") s.featureOverrides[k as Feature] = v;
  }
  if (typeof data.preset === "string") s.preset = data.preset;
  if (isRecord(data.styles)) {
    for (const [id, props] of Object.entries(data.styles)) {
      if (!isRecord(props)) continue;
      const clean: Partial<Record<Prop, string>> = {};
      for (const [p, v] of Object.entries(props)) if (typeof v === "string") clean[p as Prop] = v;
      s.styles[id] = clean;
    }
  }
  for (const k of ["remoteImages", "showTree", "showOutline", "syncScroll"] as const) {
    const v = data[k];
    if (typeof v === "boolean") s[k] = v;
  }
  if (data.editLayout === "split" || data.editLayout === "editor") s.editLayout = data.editLayout;
  return s;
}
