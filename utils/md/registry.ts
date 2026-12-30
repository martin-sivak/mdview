// The list of local workspaces, and where each one is stored. Plain
// TypeScript (no Vue), so it is unit tested.
//
// A workspace is a slot: a stable id with storage keys of its own. The first
// slot ("main") keeps the keys of the single workspace that came before, so
// what a visitor already has open is the first workspace as it stands: nothing
// is copied, and tabs still running an older build keep working on it.
// The list itself is small and lives in localStorage (synchronous), so a
// workspace's settings apply before the first paint.
import { lsGet, lsSet } from "./storage";
import { sanitizeSettings, type Settings } from "./settings";

export const MAIN = "main";
export const REGISTRY_KEY = "mdview.workspaces.v1";
/** The workspace this tab shows (survives a reload, not a closed tab) */
export const ACTIVE_KEY = "mdview.active.v1";
/** The workspace used last in any tab: where a new tab starts */
export const LAST_KEY = "mdview.lastActive.v1";

/** Settings a workspace sets for itself; any field left out follows the global settings */
export type SettingsOverride = Partial<Settings>;

export interface WsEntry {
  id: string;
  /** Shown name; follows what was opened (a folder's name) while `auto` */
  name: string;
  auto: boolean;
  created: number;
  /** Last switched to or saved */
  used: number;
  /** Bytes and files as last saved */
  size: number;
  files: number;
  /** Holds the sample documents: opening the sample again comes back here */
  sample?: boolean;
  settings?: SettingsOverride;
}

export interface SlotKeys {
  slot: string;
  data: string;
  rev: string;
  cur: string;
  backup: string;
  closed: string;
  saving: string;
  lock: string;
  /** Database for tombstones that localStorage refused (see closedDb) */
  closedDb: string;
  /** BroadcastChannel its saves are announced on */
  channel: string;
}

/** Storage keys of a slot: the first one keeps those of the single workspace before it */
export function keysFor(slot: string): SlotKeys {
  if (slot === MAIN)
    return {
      slot,
      data: "mdview.workspace.v1",
      rev: "mdview.workspace.v1.rev",
      cur: "mdview.workspace.v1.current",
      backup: "mdview.unsaved.v1",
      closed: "mdview.closed.v1",
      saving: "mdview.saving.v1",
      lock: "mdview-workspace",
      closedDb: "mdview-closed",
      // older builds listen here and take any newer revision as their own workspace's
      channel: "mdview",
    };
  return {
    slot,
    data: `mdview.ws.${slot}`,
    rev: `mdview.ws.${slot}.rev`,
    cur: `mdview.ws.${slot}.current`,
    backup: `mdview.unsaved.v1:${slot}`,
    closed: `mdview.closed.v1:${slot}`,
    saving: `mdview.saving.v1:${slot}`,
    lock: `mdview-workspace:${slot}`,
    closedDb: "mdview-closed.v2",
    channel: "mdview.v2",
  };
}

/** Slot ids: short, and safe inside key names */
export const newSlotId = () => (Math.random().toString(36).slice(2, 10) + Date.now().toString(36)).replace(/[^a-z0-9]/g, "");
const validId = (v: unknown): v is string => typeof v === "string" && /^[a-z0-9]{1,40}$/.test(v);

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown, d = 0) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : d);

/** Groups of settings that only make sense together: one is overridden with the other */
export const SETTING_GROUPS: (keyof Settings)[][] = [
  ["profile", "featureOverrides"],
  ["preset", "styles"],
  ["remoteImages"],
  ["showTree"],
  ["showOutline"],
  ["editLayout"],
  ["syncScroll"],
];

/**
 * A workspace's overrides as read back: each group present in full and of
 * the right shape is kept (checked by the same rules as the global settings),
 * anything else is left to the global settings.
 */
export function sanitizeOverride(data: unknown): SettingsOverride {
  if (!isRecord(data)) return {};
  const clean = sanitizeSettings(data);
  const out: SettingsOverride = {};
  for (const g of SETTING_GROUPS) {
    if (!g.every((k) => k in data)) continue;
    // a field that did not pass the check fell back to its default: the group is not trusted
    // (maps are cleaned entry by entry instead: a record is enough)
    const valid = (k: keyof Settings) =>
      k === "featureOverrides" || k === "styles" ? isRecord(data[k]) : JSON.stringify(clean[k]) === JSON.stringify(data[k]);
    if (!g.every(valid)) continue;
    for (const k of g) (out as Record<string, unknown>)[k] = clean[k];
  }
  return out;
}

/** A copy of plain JSON data (settings): unlike structuredClone it also copies Vue's reactive proxies */
export const clone = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

/** Settings with a workspace's overrides on top */
export function effectiveSettings(global: Settings, o: SettingsOverride | undefined): Settings {
  const s = clone(global);
  if (!o) return s;
  for (const g of SETTING_GROUPS) if (g.every((k) => k in o)) for (const k of g) (s as unknown as Record<string, unknown>)[k] = clone(o[k]);
  return s;
}

function sanitizeEntry(v: unknown): WsEntry | null {
  if (!isRecord(v) || !validId(v.id)) return null;
  const e: WsEntry = {
    id: v.id,
    name: typeof v.name === "string" ? v.name.slice(0, 200) : "",
    auto: v.auto !== false,
    created: num(v.created),
    used: num(v.used),
    size: num(v.size),
    files: num(v.files),
  };
  if (v.sample === true) e.sample = true;
  const o = sanitizeOverride(v.settings);
  if (Object.keys(o).length) e.settings = o;
  return e;
}

/** The workspaces, most recently used first */
export function readRegistry(): WsEntry[] {
  try {
    // damaged: read as empty; the stored workspaces are listed again from their own records (useWorkspace's recoverList)
    const raw = JSON.parse(lsGet(REGISTRY_KEY) ?? "[]") as unknown;
    const list = (Array.isArray(raw) ? raw : []).map(sanitizeEntry).filter((e): e is WsEntry => !!e);
    const seen = new Set<string>();
    return list.filter((e) => !seen.has(e.id) && seen.add(e.id)).sort((a, b) => b.used - a.used);
  } catch {
    return [];
  }
}

/** Whether the last write of the list reached localStorage (false: full or blocked; it then lasts for this visit) */
export let registryStored = true;
export function writeRegistry(list: WsEntry[]): boolean {
  registryStored = lsSet(REGISTRY_KEY, JSON.stringify(list));
  return registryStored;
}

/**
 * Change one workspace's entry, adding it if absent. Read fresh and written
 * at once (synchronously), so another tab's change to another entry is kept.
 */
export function upsertEntry(id: string, patch: Partial<Omit<WsEntry, "id">>, now = Date.now()): WsEntry[] {
  const list = readRegistry();
  const i = list.findIndex((e) => e.id === id);
  const base: WsEntry = i >= 0 ? list[i]! : { id, name: "", auto: true, created: now, used: now, size: 0, files: 0 };
  const next = { ...base, ...patch, id };
  if (next.settings && !Object.keys(next.settings).length) delete next.settings;
  if (i >= 0) list[i] = next;
  else list.push(next);
  writeRegistry(list);
  return readRegistry();
}

export function removeEntry(id: string): WsEntry[] {
  writeRegistry(readRegistry().filter((e) => e.id !== id));
  return readRegistry();
}

function session(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

/** The workspace a tab starts on: its own (a reload), else the one used last, else the most recent, else the first */
export function initialSlot(): string {
  const list = readRegistry();
  let mine: string | null = null;
  try {
    mine = session()?.getItem(ACTIVE_KEY) ?? null;
  } catch {
    /* blocked */
  }
  // a reload stays where it was, even on a workspace not listed yet (new and empty)
  if (validId(mine)) return mine;
  const last = lsGet(LAST_KEY);
  if (validId(last) && list.some((e) => e.id === last)) return last;
  return list[0]?.id ?? MAIN;
}

export function rememberSlot(id: string) {
  try {
    session()?.setItem(ACTIVE_KEY, id);
  } catch {
    /* blocked */
  }
  lsSet(LAST_KEY, id);
}

/** Name to show: the given one, or what is open, or a placeholder */
export function displayName(e: Pick<WsEntry, "name"> | undefined, label = ""): string {
  return (e?.name || label || "").trim() || "New workspace";
}

/** "1.2 MB" */
export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  const u = ["KB", "MB", "GB"];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${u[i]}`;
}
