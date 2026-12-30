// The open files, the current document, and their persistence in IndexedDB.
import { computed, reactive, ref, shallowRef, triggerRef, watch } from "vue";
import * as kv from "idb-keyval";
import { zipSync, strToU8 } from "fflate";
import { basename, clashKey, docHash, extname, isImage, isMarkdown, join, mimeOf, normalize } from "../utils/md/paths";
import {
  decodeText,
  gunzipLimited,
  isJunk,
  kindOf,
  makeFile,
  pickEntry,
  readZip,
  singleTopFolder,
  sniff,
  sortPaths,
  topNames,
  uniquePath,
  LIMITS,
  type WsFile,
} from "../utils/md/vfs";
import { sanitizeSvg } from "../utils/md/render";
import { hasLocalStorage, lsGet, lsRemove, lsSet } from "../utils/md/storage";
import { applyPatch, diffSpans, makePatch, patchSize, type TextPatch } from "../utils/md/backup";
import { displayText } from "../utils/md/remote";
import { readClosed, removeClosed, writeClosed } from "../utils/md/closedDb";
import { displayName, keysFor, MAIN, newSlotId, rememberSlot, type SlotKeys, type WsEntry } from "../utils/md/registry";
import { activeSlot, deleteEntry, listGuard, listUnsaved, updateEntry, wsEntries } from "./useRegistry";

/**
 * idb-keyval calls that always fail as a rejected promise. Where reading
 * window.indexedDB itself throws (a sandboxed or opaque origin) they threw
 * synchronously, past every .catch(): an undo lost the workspace it was
 * restoring, and a restore its error message.
 */
const safe =
  <A extends unknown[], R>(fn: (...a: A) => Promise<R>) =>
  (...a: A): Promise<R> => {
    try {
      return fn(...a);
    } catch (e) {
      return Promise.reject(e);
    }
  };
const idbGet = safe(kv.get);
const idbGetMany = safe(kv.getMany);
const idbSet = safe(kv.set);
const idbSetMany = safe(kv.setMany);
const idbDel = safe(kv.del);

const files = shallowRef(new Map<string, WsFile>());
const current = ref<string | null>(null);
const label = ref("");
const baseUrl = ref<string | undefined>(undefined);
const restored = ref(false);
const status = reactive({ busy: false, message: "" });
const urls = new Map<string, string>();
/**
 * What the page may show for each image, by path: a raster image typed by its
 * sniffed bytes, or a sanitised copy of an SVG. Only these ever get object
 * URLs; the original bytes stay in WsFile.blob (for download and zip export)
 * and are never navigable, so SVG or HTML under any name cannot run on this
 * origin. Not persisted: restore() derives them again.
 */
const views = new Map<string, Blob>();
/** Bumped by every change to the workspace, so a slow restore() can tell it was overtaken */
let generation = 0;

/**
 * Where this tab's workspace is stored: its slot's keys (see utils/md/registry).
 * Per slot: the workspace record, its revision record (the revision and the
 * tab that wrote it, so a save can check it without reading every file back),
 * the document last shown (any tab's, last writer wins, no revision, so
 * navigating never makes other tabs stale), the unload backup, the tombstones,
 * the saving marker and the lock. Every async path takes them once, at its
 * start: a switch to another workspace meanwhile must not send its writes there.
 */
let slot = activeSlot.value;
let K: SlotKeys = keysFor(slot);
const BACKUP_MAX = 2_000_000;
/** Documents longer than this are backed up as patches against their stored text */
const PATCH_FROM = 4096;

interface RevMeta {
  rev: number;
  tab: string;
  /** what the workspace list shows of it, so a lost or damaged list can be rebuilt (see recoverList) */
  label?: string;
  /** a name given by hand */
  name?: string;
  files?: number;
  size?: number;
}
interface StoredWorkspace {
  files: WsFile[];
  current: string | null;
  label: string;
  baseUrl?: string;
  savedAt?: number;
  rev?: number;
  /** Which workspace this is (see wsId); absent in records saved before it existed */
  id?: string;
}
interface Backup {
  /** The stored workspace (StoredWorkspace.id) its texts and patches belong to */
  id?: string;
  rev: number;
  tab: string;
  savedAt: number;
  /** Full text, or for a big document the edit since its last stored text */
  files: Record<string, string | TextPatch>;
}

/**
 * Each document's text as last stored (saved or restored): the base the
 * unload backup's patches are made against.
 */
const storedTexts = new Map<string, string>();
/**
 * Text of each document as it was opened (or last downloaded), so an edit that
 * is undone back to it is not "edited" any more. Memory only: a document
 * restored with edits has no known original and stays edited.
 */
const cleanTexts = new Map<string, string>();
/** When this tab last wrote the unload backup */
let backupWrittenAt = 0;
/**
 * Identity of the workspace in memory, new on every replace and close, and of
 * the one in storage as this tab last loaded or wrote it. The unload backup is
 * tagged with it and applies only to that very workspace: after a replace
 * whose save never finished, the new workspace's texts were applied by path
 * onto the old one (its README getting the new README's text).
 */
let wsId = "";
let storedWsId = "";
const newWsId = () => Math.random().toString(36).slice(2) + Date.now().toString(36);

const TAB = Math.random().toString(36).slice(2) + Date.now().toString(36);
/** Revision of the stored workspace this tab last loaded or wrote */
let knownRev = 0;
/**
 * Another tab saved a newer workspace: this tab no longer writes (it would
 * overwrite that tab's work) and the page asks the user to reload.
 */
const staleTab = ref(false);
/** The running restore(); user actions that change the workspace wait for it */
let restoring: Promise<void> | null = null;
/** The current document as last stored: restoring it must not count as a change (that save made other tabs stale) */
let storedCurrent: string | null = null;
/** `generation` as of the last stored (or restored) content; equal means only the current document changed */
let contentGen = 0;

/** Lookup by clashKey, so "README.md" and "readme.md" (or "ß.md" and "SS.md") clash as on macOS and Windows disks */
function ciSet(paths: Iterable<string>): Set<string> {
  const s = new Set<string>();
  for (const p of paths) s.add(clashKey(p));
  return s;
}

/**
 * Bumped when files are added or removed (not when a text is edited): what the
 * rendered page depends on besides its own text. Re-wiring a 2.5 MB document's
 * links on every keystroke was part of what made typing slow.
 */
const structure = ref(0);

function touch() {
  generation++;
  // anything opened, edited or removed after a close is newer than what an undo would bring back
  dropUndo();
  // after an unreadable restore the workspace started empty: any content now
  // (opened, pasted, an image) is the user continuing in its place, and is saved over it
  readFailed = false;
  triggerRef(files);
}

function revokeAll() {
  for (const u of urls.values()) URL.revokeObjectURL(u);
  urls.clear();
  views.clear();
  cleanTexts.clear();
}

function forget(path: string) {
  const u = urls.get(path);
  if (u) URL.revokeObjectURL(u);
  urls.delete(path);
  views.delete(path);
  cleanTexts.delete(path);
}

/** Blob URL of an image's display copy (see `views`); never of the original bytes. */
function urlFor(path: string): string | undefined {
  if (!files.value.get(path)?.blob) return undefined;
  const blob = views.get(path);
  if (!blob) return undefined;
  let u = urls.get(path);
  if (!u) {
    u = URL.createObjectURL(blob);
    urls.set(path, u);
  }
  return u;
}

/**
 * What an image file may be shown as, decided by its bytes, not its name or
 * reported type: raster images get their sniffed (inert) image type; SVG, by
 * sniffing or by name, and gzipped .svgz get a sanitised copy; anything else
 * (HTML saved as x.png, say) is not shown at all.
 */
async function displayCopy(f: WsFile): Promise<Blob | undefined> {
  if (!f.blob || f.kind !== "image") return undefined;
  try {
    const s = sniff(new Uint8Array(await f.blob.slice(0, 512).arrayBuffer()));
    if (s.kind === "raster") return f.blob.slice(0, f.blob.size, s.mime);
    let text: string | undefined;
    if (s.kind === "gzip") {
      const raw = gunzipLimited(new Uint8Array(await f.blob.arrayBuffer()));
      if (raw) text = decodeText(raw);
    } else if (s.kind === "svg" || ["svg", "svgz"].includes(extname(f.path)) || f.blob.type === "image/svg+xml") {
      text = decodeText(new Uint8Array(await f.blob.arrayBuffer()));
    }
    return text === undefined ? undefined : new Blob([sanitizeSvg(text)], { type: "image/svg+xml" });
  } catch {
    return undefined;
  }
}

/** Stored originals are typed by their path, never by what the browser or a drop claimed */
function typedByPath(f: WsFile): WsFile {
  if (!f.blob || f.kind === "md") return f;
  const type = f.kind === "image" ? mimeOf(f.path) : "application/octet-stream";
  return f.blob.type === type ? f : { ...f, blob: f.blob.slice(0, f.blob.size, type) };
}

/** Edited files not yet downloaded would be lost: ask first. True to go ahead. */
function confirmDiscard(action = "Open the new files anyway? Your edits will be lost."): boolean {
  const n = [...files.value.values()].filter((f) => f.dirty).length;
  if (!n || typeof confirm !== "function") return true;
  return confirm(`${n} edited file${n === 1 ? " has" : "s have"} not been downloaded. ${action}`);
}

export interface AddResult {
  /** Paths the files were stored under (differs from the input when renamed) */
  paths: string[];
  /** Files added under a new name because the path was already taken */
  renamed: number;
}

/**
 * Put files into the workspace. `replace` swaps the whole workspace and asks
 * first when edits would be lost (false when the user cancels). Otherwise an
 * existing file is never overwritten: a clashing file is added as "name (2).md".
 */
async function addFiles(
  list: WsFile[],
  opts: { replace?: boolean; label?: string; open?: string; baseUrl?: string; confirmed?: boolean } = {},
): Promise<AddResult | false> {
  // opened while the stored workspace is still loading: wait, then ask about its edits as usual
  if (restoring) await restoring;
  const incoming = list.map((f) => typedByPath({ ...f, path: normalize(f.path) })).filter((f) => f.path && !isJunk(f.path));
  const shown = await Promise.all(incoming.map(displayCopy));
  if (opts.replace && !opts.confirmed && !confirmDiscard()) return false;
  if (opts.replace) {
    revokeAll();
    files.value = new Map();
    baseUrl.value = undefined;
    // a different workspace: nothing of the old one is a base for its backups,
    // and until it is stored there is no backup at all (see writeBackup)
    wsId = newWsId();
    storedTexts.clear();
    clearBackup();
  }
  const result: AddResult = { paths: [], renamed: 0 };
  const taken = ciSet(files.value.keys());
  incoming.forEach((f, i) => {
    // the incoming name keeps its case; a case-only clash still gets " (2)"
    const path = uniquePath(f.path, (p) => taken.has(clashKey(p)));
    taken.add(clashKey(path));
    if (path !== f.path) result.renamed++;
    forget(path);
    files.value.set(path, path === f.path ? f : { ...f, path });
    if (f.kind === "md" && !f.dirty) cleanTexts.set(path, f.text ?? "");
    const v = shown[i];
    if (v) views.set(path, v);
    result.paths.push(path);
  });
  if (opts.baseUrl !== undefined) baseUrl.value = opts.baseUrl;
  if (opts.label !== undefined) label.value = opts.label;
  touch();
  structure.value++;
  const target = opts.open ?? (opts.replace || !current.value ? pickEntry(result.paths) : undefined);
  if (target) open(target);
  scheduleSave();
  return result;
}

function open(path: string, hash = "") {
  if (!files.value.has(path)) return;
  current.value = path;
  const h = docHash(path, hash);
  if (location.hash !== h) history.pushState(null, "", h);
}

/** Remove one file; asks first if it has edits not yet downloaded. False when cancelled. */
function removeFile(path: string): boolean {
  const f = files.value.get(path);
  if (f?.dirty && typeof confirm === "function" && !confirm(`${displayText(basename(path))} has edits that have not been downloaded. Remove it anyway?`))
    return false;
  forget(path);
  files.value.delete(path);
  touch();
  structure.value++;
  if (current.value === path) {
    // the address bar follows the document now shown, so a reload does not point at the removed file
    const next = pickEntry([...files.value.keys()]);
    if (next) {
      current.value = next;
      history.replaceState(null, "", docHash(next));
    } else {
      current.value = null;
      history.replaceState(null, "", location.pathname + location.search);
    }
  }
  scheduleSave();
  return true;
}

function updateText(path: string, text: string) {
  const f = files.value.get(path);
  if (!f || f.text === text) return;
  const clean = cleanTexts.get(path);
  files.value.set(path, { ...f, text, size: text.length, dirty: clean === undefined || text !== clean });
  touch();
  scheduleSave();
}

/**
 * Closed workspaces whose stored copy may still be on disk, in localStorage
 * (written synchronously, so it holds even if the tab goes away at once).
 * Closing waits for any save already running (it holds the storage lock), and
 * a reload or tab close in that time used to let the save's write land and the
 * delete never start: the closed workspace came back. restore() treats a
 * record of a closed workspace as deleted (and deletes it), and ignores the
 * saving marker of its unfinished write. Another tab's later save of the same
 * workspace survives: only a record no newer than the close, or written by
 * the closing tab itself, is a closed one.
 */
interface Tombstone {
  /** the slot it was closed in (absent: the first slot, or an older build) */
  slot?: string;
  /** the closed workspace's ids: in memory and as stored (they differ while a replace is being saved) */
  ids: string[];
  /** the revision the closing tab knew: a record up to it was the closed workspace */
  rev: number;
  tab: string;
  /** which close wrote it, so it is removed by that close only */
  key: string;
}
function parseTombstones(raw: string | null | undefined): Tombstone[] {
  try {
    const v = JSON.parse(raw ?? "[]") as unknown;
    return Array.isArray(v) ? (v as Tombstone[]).filter((t) => t && Array.isArray(t.ids) && typeof t.rev === "number") : [];
  } catch {
    return [];
  }
}
/** sessionStorage, the second synchronous place (its own quota: it has room when localStorage is full; it survives a reload, not a closed tab) */
function session(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.sessionStorage;
  } catch {
    return null;
  }
}
function readTombstones(k: SlotKeys): Tombstone[] {
  let inSession: string | null = null;
  try {
    inSession = session()?.getItem(k.closed) ?? null;
  } catch {
    /* blocked */
  }
  const all = [...parseTombstones(lsGet(k.closed)), ...parseTombstones(inSession)];
  return all.filter((t, i) => all.findIndex((u) => u.key === t.key) === i);
}
/**
 * False when localStorage did not take them (full or blocked). sessionStorage
 * then gets them, as a quick guard for a reload, but it goes with the tab: the
 * caller also needs another place.
 */
function writeTombstones(k: SlotKeys, list: Tombstone[]): boolean {
  const ss = session();
  if (!list.length) {
    lsRemove(k.closed);
    try {
      ss?.removeItem(k.closed);
    } catch {
      /* blocked */
    }
    return true;
  }
  const json = JSON.stringify(list);
  if (lsSet(k.closed, json)) return true;
  try {
    ss?.setItem(k.closed, json);
  } catch {
    /* full or blocked too */
  }
  return false;
}
/** IndexedDB tombstones not yet landed: a reload now could bring the closed workspace back */
let closeUnsure = 0;
/** Whether a stored record (with the revision record written with it) belongs to a closed workspace */
function isClosed(list: Tombstone[], id: string | undefined, meta: RevMeta | undefined): boolean {
  const rev = meta?.rev ?? 0;
  return list.some((t) => t.ids.includes(id ?? "") && (rev <= t.rev || meta?.tab === t.tab));
}

async function closeAll() {
  const k = K;
  generation++;
  closes++;
  // before anything can go wrong or the tab can go away: this workspace is closed
  let idbTomb: Promise<boolean> | null = null;
  const tomb: Tombstone | null = staleTab.value ? null : { slot: k.slot, ids: [...new Set([wsId, storedWsId])], rev: knownRev, tab: TAB, key: newWsId() };
  if (tomb) {
    const list = [...readTombstones(k), tomb];
    // full localStorage: this tab's unload backup belongs to the closed workspace anyway, and makes room
    if (!writeTombstones(k, list) && (clearBackup(k), !writeTombstones(k, list))) {
      // Refused (sessionStorage may have taken it, but that guards a reload
      // only: it goes with the tab). Into IndexedDB too, issued now rather
      // than after the lock. That takes a few milliseconds, and leaving the
      // page in them drops it (and the delete): until it lands, leaving asks
      // first (beforeunload).
      closeUnsure++;
      idbTomb = writeClosed([tomb], k.closedDb)
        .then(() => true)
        .catch(() => false)
        .finally(() => closeUnsure--);
    }
  }
  dropUndo();
  structure.value++;
  cancelSave();
  storedTexts.clear();
  wsId = newWsId();
  revokeAll();
  files.value = new Map();
  current.value = null;
  label.value = "";
  baseUrl.value = undefined;
  history.replaceState(null, "", location.pathname);
  clearBackup(k);
  // a stale tab only forgets its own copy: the stored workspace belongs to the newer tab
  if (staleTab.value) return;
  await withLock(k, async () => {
    const meta = (await idbGet(k.rev)) as RevMeta | undefined;
    if ((meta?.rev ?? 0) > knownRev) return markStale();
    const rev = Math.max(meta?.rev ?? 0, knownRev) + 1;
    await idbDel(k.data);
    await idbSetMany([[k.rev, { rev, tab: TAB } satisfies RevMeta]]);
    knownRev = rev;
    // nothing stored now: files opened next have no stored base either
    storedWsId = wsId;
    // a write of the closed workspace that never finished is nothing to report
    if (closedMarker(k, tomb ? [tomb] : [])) lsRemove(k.saving);
    announce(k, rev);
  })
    // done (deleted, or another tab's newer workspace is there): the tombstone has done its work
    .then(async () => {
      if (!tomb) return;
      writeTombstones(
        k,
        readTombstones(k).filter((t) => t.key !== tomb.key),
      );
      if (idbTomb && (await idbTomb)) await removeClosed([tomb.key], k.closedDb);
    })
    // storage failed: the tombstone stays, and the next restore deletes the record
    .catch(() => {});
}

/** The saving marker, if it is that of a write of a closed workspace */
function closedMarker(k: SlotKeys, list: Tombstone[]): boolean {
  try {
    const mk = JSON.parse(lsGet(k.saving) ?? "null") as { id?: string } | null;
    return !!mk && list.some((t) => t.ids.includes(mk.id ?? ""));
  } catch {
    return false;
  }
}

/** Bumped by every close: a save that was already running for the closed workspace must not write it back */
let closes = 0;

/** What a close took away, kept in memory only while its Undo is offered */
interface ClosedWorkspace {
  files: WsFile[];
  clean: Map<string, string>;
  label: string;
  baseUrl?: string;
  current: string | null;
  /** generation right after the close: anything newer in this tab retires the undo */
  gen: number;
  /** the slot it was in, and its list entry (name, settings) when it was deleted */
  slot: string;
  entry?: WsEntry;
}
let closed: ClosedWorkspace | null = null;
/** Whether undoClose() would bring the closed workspace back */
const canUndoClose = ref(false);

/** Forget the closed workspace (the Undo toast expired, or something newer happened) */
function dropUndo() {
  closed = null;
  canUndoClose.value = false;
}

/**
 * Close the workspace, keeping a copy in memory for an Undo. Storage is
 * forgotten at once, as with closeAll: a tab closed while the Undo is offered
 * leaves nothing behind. False when nothing was open.
 */
async function closeWorkspace(): Promise<boolean> {
  if (files.value.size === 0) return false;
  const snap = {
    files: [...files.value.values()],
    clean: new Map(cleanTexts),
    label: label.value,
    baseUrl: baseUrl.value,
    current: current.value,
    slot,
  };
  const done = closeAll();
  const gen = generation; // just after the close's own change
  await done;
  // a stale tab's copy is older than what is stored, and anything opened while
  // storage was being cleared is newer: no undo for either
  if (staleTab.value || generation !== gen) return true;
  closed = { ...snap, gen };
  canUndoClose.value = true;
  return true;
}

/**
 * Bring back the workspace closeWorkspace() took away, with the same edited
 * files and the same originals (so an edit undone to its original is still not
 * "edited"). Refused, changing nothing, once anything newer happened: in this
 * tab (a generation since the close) or in another (a newer stored revision).
 */
/** From the click: a reload before the restored workspace is saved again would lose it (beforeunload asks) */
async function undoCloseNow(): Promise<boolean> {
  undoSaving = true;
  try {
    return await undoCloseSteps();
  } finally {
    undoSaving = false;
  }
}
async function undoCloseSteps(): Promise<boolean> {
  const snap = closed;
  if (!snap || staleTab.value || generation !== snap.gen) {
    dropUndo();
    return false;
  }
  dropUndo();
  // deleted, and this tab moved on to another workspace: back to its slot first
  const from = slot;
  if (snap.slot !== slot && !(await switchToNow(snap.slot, { keepUndo: true }))) return false;
  // Another tab opened something in the deleted workspace's place since (it is
  // there now, or its revision is newer than the close): that is newer than
  // what the undo would bring back, and is never written over.
  const meta = (await idbGet(K.rev).catch(() => undefined)) as RevMeta | undefined;
  if (files.value.size || staleTab.value || (meta?.rev ?? 0) > knownRev) {
    // refused: back to the workspace this tab was showing
    if (from !== slot) await switchToNow(from);
    return false;
  }
  if (snap.entry) updateEntry(snap.slot, { ...snap.entry, used: Date.now() });
  // Nothing is read from storage first: the workspace is back in memory and its
  // save starts at once. Another tab that wrote since has made this one stale
  // (its announcement) or does so in the save's own revision check, under the
  // lock, which then writes nothing over it.
  undoSaving = true;
  try {
    // through the ordinary open path: display copies (image URLs) are made again
    const res = await addFiles(snap.files, { replace: true, confirmed: true, label: snap.label, baseUrl: snap.baseUrl, open: snap.current ?? undefined });
    if (!res) return false;
    cleanTexts.clear();
    for (const [p, t] of snap.clean) if (files.value.has(p)) cleanTexts.set(p, t);
    // a document restored without any record of its original stays as it was (edited)
    triggerRef(files);
    // saved now, not after the debounce (addFiles usually started it already)
    if (saveTimer !== undefined || maxTimer !== undefined) runSave();
    await lastSave;
  } finally {
    // Until here a reload would lose the workspace again: beforeunload asks
    // first (see the listener below). That is the remaining window: from the
    // click until the write lands, and only where the browser shows the prompt.
    undoSaving = false;
  }
  // back in memory even if the save then found a newer workspace of another
  // tab's (nothing was written over it; this tab says it is out of date)
  return true;
}
/** An undo's save has not landed yet: leaving the page now would lose the workspace */
let undoSaving = false;

// ------------------------------------------------------------- workspaces --

/** Bumped by every switch: work started for one workspace must not touch the next one's state */
let switches = 0;
/** Storage refused at start-up: there is only this visit's workspace, and switching would lose it */
const blocked = ref(false);

/**
 * Whether what is open is safely stored: nothing changed since the last
 * stored state, by this tab, of the workspace in memory.
 */
function isStored(): boolean {
  // (a stale tab that changed nothing since it loaded holds an older copy of what is stored: nothing of it is lost)
  return files.value.size === 0 || (!storageBlocked && !readFailed && contentGen === generation && storedWsId === wsId && wsId !== "");
}

/**
 * Show another workspace in this tab. What is open is saved first (pending
 * edits included), so nothing is asked; only when it cannot be stored
 * (blocked or failing storage, another tab's newer copy) does it ask before
 * leaving it behind. False when the user stays.
 */
async function switchToNow(id: string, opts: { keepUndo?: boolean } = {}): Promise<boolean> {
  if (restoring) await restoring;
  if (id === slot) return true;
  // the pending save now, and wait for whatever is writing
  if (saveTimer !== undefined || maxTimer !== undefined) runSave();
  await lastSave;
  await issued;
  // typing while that save ran: those edits are saved too, not reported as unsaveable
  for (let i = 0; i < 3 && !isStored() && !staleTab.value && !storageBlocked && !readFailed; i++) {
    cancelSave();
    await save();
  }
  if (!isStored()) {
    const n = [...files.value.values()].filter((f) => f.dirty).length;
    const what = n ? `${n} edited file${n === 1 ? "" : "s"}` : "The files open now";
    const were = n === 1 ? "was" : "were";
    const why = staleTab.value ? `${were} not saved: another tab changed or deleted this workspace` : `could not be saved in this browser`;
    if (typeof confirm === "function" && !confirm(`${what} ${why}. Switch anyway? They will be lost.`)) return false;
  }
  switches++;
  generation++;
  cancelSave();
  if (!opts.keepUndo) dropUndo();
  revokeAll();
  storedTexts.clear();
  files.value = new Map();
  current.value = null;
  label.value = "";
  baseUrl.value = undefined;
  wsId = storedWsId = "";
  knownRev = 0;
  staleTab.value = false;
  storedCurrent = null;
  contentGen = generation;
  readFailed = false;
  provenBackup = 0;
  backupWrittenAt = 0;
  backupFailed = false;
  if (!storageBlocked) storageError.value = "";
  structure.value++;
  slot = id;
  K = keysFor(id);
  activeSlot.value = id;
  rememberSlot(id);
  if (typeof history !== "undefined") history.replaceState(null, "", location.pathname + location.search);
  restored.value = false;
  await restore();
  if (wsEntries.value.some((e) => e.id === id)) updateEntry(id, { used: Date.now() });
  if (current.value) history.replaceState(null, "", docHash(current.value));
  return true;
}

/** An empty, new workspace (listed once something is opened in it, or it is named) */
function newWorkspaceNow(): Promise<boolean> {
  return switchToNow(newSlotId());
}

/**
 * Delete the workspace shown: its files are forgotten on this device at once
 * (see closeWorkspace) and it leaves the list; the tab moves to the most
 * recently used other workspace, if there is one. undoClose() brings it back,
 * name and settings included, while its Undo is offered.
 */
async function deleteWorkspaceNow(): Promise<boolean> {
  const id = slot;
  const entry = wsEntries.value.find((e) => e.id === id);
  // a tab out of date has an older copy: the workspace belongs to the newer tab (its toast says to reload)
  if (staleTab.value) return false;
  if (!entry && files.value.size === 0 && !readFailed) return false;
  const lbl = label.value;
  // out of the list before the delete starts: a reload while it waits for the lock must not list it again
  deleteEntry(id);
  // Nothing open (a workspace that could not be read back, say): its stored
  // record goes all the same.
  const undoable = files.value.size ? await closeWorkspace() : (await closeAll(), false);
  if (staleTab.value) {
    // another tab saved a newer copy meanwhile: nothing was deleted, and it stays listed
    if (entry) updateEntry(id, entry);
    return false;
  }
  // An empty workspace has nothing to close, but its name and settings are
  // deleted too: it gets an undo of its own. Never an older delete's undo,
  // which the toast would then name as this one.
  let snap: ClosedWorkspace | null = undoable ? closed : null;
  if (!snap) {
    dropUndo();
    if (entry && !staleTab.value) {
      snap = closed = { files: [], clean: new Map(), label: lbl, current: null, gen: generation, slot: id };
      canUndoClose.value = true;
    }
  }
  if (snap) snap.entry = entry;
  const next = wsEntries.value.find((e) => e.id !== id);
  if (next && (await switchToNow(next.id, { keepUndo: true })) && closed === snap && snap) snap.gen = generation;
  return true;
}

/**
 * Workspace actions run one at a time: two switches at once (a second pick
 * while a save was running) both reset the state and shared one restore,
 * showing a workspace empty that the next file opened then overwrote.
 */
let queue: Promise<unknown> = Promise.resolve();
function serial<A extends unknown[], R>(fn: (...a: A) => Promise<R>): (...a: A) => Promise<R> {
  return (...a: A) => {
    const run = queue.then(() => fn(...a));
    queue = run.catch(() => {});
    return run;
  };
}
const switchTo = serial(switchToNow);
const newWorkspace = serial(newWorkspaceNow);
const deleteWorkspace = serial(deleteWorkspaceNow);
const undoClose = serial(undoCloseNow);
const openAsWorkspace = serial(openAsWorkspaceNow);

/** Name the workspace shown; an empty name goes back to following what is opened */
/** Whether this tab may add the workspace shown to the list (not when it is out of date, or another tab deleted it) */
function mayList(): boolean {
  return wsEntries.value.some((e) => e.id === slot) || !(staleTab.value || (files.value.size > 0 && wsId !== "" && storedWsId === wsId));
}
listGuard.allow = mayList;
function renameWorkspace(name: string) {
  const n = name.trim().slice(0, 200);
  const listed = wsEntries.value.some((e) => e.id === slot);
  // no name for a workspace not listed yet: nothing to list; and a tab out of
  // date does not list again a workspace another tab deleted
  // (unlisted, yet stored by this tab: it was listed then, so another tab deleted it)
  if (!listed && (!n || staleTab.value || (files.value.size > 0 && wsId !== "" && storedWsId === wsId))) return;
  updateEntry(slot, n ? { name: n, auto: false } : { name: label.value, auto: true });
  // Into the revision record too (a rebuilt list keeps it), without a new
  // revision: a name is not a change to the files, and makes no tab stale.
  const k = K;
  if (!staleTab.value && !storageBlocked)
    void withLock(k, async () => {
      const meta = (await idbGet(k.rev)) as RevMeta | undefined;
      if (meta && meta.rev === knownRev && k === K) await idbSet(k.rev, { ...meta, name: n || undefined } satisfies RevMeta);
    }).catch(() => {});
}

/**
 * Open files as a workspace of their own. Into the one shown when it is
 * empty; otherwise into a new one (or, for the sample, the sample's own), so
 * nothing open is replaced. With storage blocked there is only one workspace,
 * replaced as before (asking first about edits).
 */
async function openAsWorkspaceNow(
  list: WsFile[],
  opts: { label?: string; open?: string; baseUrl?: string; sample?: boolean } = {},
): Promise<AddResult | false> {
  if (restoring) await restoring;
  if (!storageBlocked) {
    const sample = opts.sample ? wsEntries.value.find((e) => e.sample) : undefined;
    if (sample && sample.id !== slot) {
      if (!(await switchToNow(sample.id))) return false;
      // still there: shown as it was left, edits and all
      if (files.value.size) return { paths: [], renamed: 0 };
    } else if (files.value.size && !(sample && sample.id === slot)) {
      if (!(await switchToNow(newSlotId()))) return false;
    }
  }
  // Replacing what is open (the sample opened again over itself, or storage
  // blocked) asks first about edits, as before; an empty workspace has none.
  const res = await addFiles(list, {
    replace: true,
    confirmed: files.value.size === 0 || undefined,
    label: opts.label,
    open: opts.open,
    baseUrl: opts.baseUrl,
  });
  if (res && opts.sample && !storageBlocked) updateEntry(slot, { sample: true });
  return res;
}

const givenName = (id: string) => {
  const e = wsEntries.value.find((x) => x.id === id);
  return e && !e.auto ? e.name : undefined;
};
const sizeOf = (list: WsFile[]) => list.reduce((n, f) => n + (f.blob?.size ?? f.size ?? 0), 0);

/**
 * Rebuild list entries for workspaces stored without one: the list (in
 * localStorage) was damaged, cleared, or could not be written (storage full).
 * Each stored workspace's small revision record says what to show; the
 * workspaces themselves are not read. Runs once, after the first restore.
 */
let recovered = false;
async function recoverList() {
  if (recovered || storageBlocked) return;
  recovered = true;
  try {
    const keys = (await safe(kv.keys)()) as IDBValidKey[];
    const all = new Set(keys.map(String));
    for (const key of all) {
      const m = /^mdview\.ws\.([a-z0-9]+)\.rev$/.exec(key) ?? (key === "mdview.workspace.v1.rev" ? [key, MAIN] : null);
      const id = m?.[1];
      if (!id || wsEntries.value.some((e) => e.id === id)) continue;
      const k = keysFor(id);
      // only a workspace with a record (a deleted one keeps its revision, not its record)
      if (!all.has(k.data)) continue;
      // A delete that never finished (its tombstone is written before the record
      // goes, in localStorage or in IndexedDB): finished here, as restore() does
      // for the workspace it opens. Not listed again either way.
      const inIdb = (await readClosed<Tombstone>(k.closedDb).catch(() => [] as Tombstone[])).filter((t) => (t.slot ?? MAIN) === k.slot);
      const tombs = [...readTombstones(k), ...inIdb];
      if (tombs.length) {
        const gone = await withLock(k, async () => {
          const [d, m] = (await idbGetMany([k.data, k.rev])) as [StoredWorkspace | undefined, RevMeta | undefined];
          if (!d || !isClosed(tombs, d.id, m)) return !d;
          await idbDel(k.data);
          writeTombstones(k, []);
          if (inIdb.length)
            void removeClosed(
              inIdb.map((t) => t.key),
              k.closedDb,
            ).catch(() => {});
          return true;
        });
        if (gone) continue;
      }
      const meta = (await idbGet(k.rev)) as RevMeta | undefined;
      // listed meanwhile (another tab), or its delete finished meanwhile: nothing to add
      if (wsEntries.value.some((e) => e.id === id) || readTombstones(k).length || !meta) continue;
      // deleted meanwhile in another tab (its revision record stays): the record itself, listed afresh
      if (!((await safe(kv.keys)()) as IDBValidKey[]).map(String).includes(k.data)) continue;
      // a name given by hand comes back as given; otherwise it follows what is opened, as before
      updateEntry(id, { name: meta?.name || meta?.label || "Recovered workspace", auto: !meta?.name, files: meta?.files ?? 0, size: meta?.size ?? 0, used: 0 });
    }
  } catch {
    /* no key listing (or storage refused): nothing to rebuild from */
  }
}

/** The list entry follows each save of a workspace with files: its size, and its name while that follows what is open */
function noteSaved(k: SlotKeys, record: StoredWorkspace) {
  const e = wsEntries.value.find((x) => x.id === k.slot);
  if (!e && record.files.length === 0) return;
  const size = sizeOf(record.files);
  updateEntry(k.slot, { size, files: record.files.length, used: Date.now(), ...(e?.auto !== false && record.label ? { name: record.label } : {}) });
}

// ------------------------------------------------------------ reading input --

export interface ReadResult {
  files: WsFile[];
  skipped: string[];
  /** Entries left out; can exceed skipped.length ("51 entries beyond …" is one line) */
  skippedCount: number;
  /** Name for the workspace: the folder, the zip or the single file opened */
  label: string;
  /** Added folders or zips placed under a new name ("docs (2)") because the name was taken */
  renamedFolders: number;
}

const relPath = (f: File) => (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;

/**
 * Read picked or dropped files (a folder arrives as files whose
 * webkitRelativePath starts with the folder name, from the picker and from a
 * drop alike).
 * - replace: a single top folder or a single zip becomes the workspace root.
 * - add: a folder or zip keeps its name as a top folder (renamed "name (2)" if
 *   that name is taken), so it never lands on top of the open files.
 */
async function fromFileList(list: File[], opts: { add?: boolean } = {}): Promise<ReadResult> {
  const add = !!opts.add;
  const out: WsFile[] = [];
  const skipped: string[] = [];
  let skippedCount = 0;
  const rels = list.map((f) => normalize(relPath(f)));
  const top = singleTopFolder(rels.filter((p) => p && !isJunk(p)));
  // names already used at the top of the workspace (add mode) or by this batch
  // compared lower-cased: "Docs" lands on top of "docs" on macOS and Windows
  const taken = add ? ciSet(topNames(files.value.keys())) : new Set<string>();
  const renameTop = new Map<string, string>();
  const placeTop = (name: string) => {
    let r = renameTop.get(name);
    if (r === undefined) {
      r = uniquePath(name, (p) => taken.has(clashKey(p)), { folder: true });
      taken.add(clashKey(r));
      renameTop.set(name, r);
    }
    return r;
  };
  for (let i = 0; i < list.length; i++) {
    const file = list[i]!;
    let path = rels[i]!;
    if (!path || isJunk(path)) continue;
    if (top && !add) path = path.slice(top.length + 1);
    else if (add && path.includes("/")) path = placeTop(path.split("/")[0]!) + path.slice(path.indexOf("/"));
    if (!path) continue;
    if (file.size > LIMITS.file && extname(path) !== "zip") {
      skipped.push(`${path} (too large)`);
      skippedCount++;
      continue;
    }
    if (extname(path) === "zip") {
      // several items, or adding: the zip's contents go into a folder named after it
      const inFolder = add || list.length > 1;
      const folder = path.replace(/\.zip$/i, "");
      const prefix = inFolder ? (add && !folder.includes("/") ? placeTop(folder) : folder) + "/" : "";
      const r = await readZip(new Uint8Array(await file.arrayBuffer()), prefix);
      // loops, not push(...): a big zip would overflow the call stack
      for (const f of r.files) out.push(f);
      for (const s of r.skipped) skipped.push(s);
      skippedCount += r.skippedCount;
      continue;
    }
    if (kindOf(path) === "other" && file.size > 8 * 1024 * 1024) {
      skipped.push(`${path} (not Markdown or an image)`);
      skippedCount++;
      continue;
    }
    out.push(makeFile(path, new Uint8Array(await file.arrayBuffer())));
  }
  const label = top ?? (list.length === 1 ? list[0]!.name.replace(/\.zip$/i, "") : `${out.length} file${out.length === 1 ? "" : "s"}`);
  const renamedFolders = [...renameTop].filter(([from, to]) => from !== to).length;
  return { files: out, skipped, skippedCount, label, renamedFolders };
}

/** Walk dropped folders (DataTransferItem.webkitGetAsEntry). Paths keep the folder name, as the folder picker does. */
async function fromDataTransfer(dt: DataTransfer): Promise<File[]> {
  const entries = Array.from(dt.items)
    .map((i) => (i.kind === "file" ? i.webkitGetAsEntry?.() : null))
    .filter((e): e is FileSystemEntry => !!e);
  if (entries.length === 0) return Array.from(dt.files);
  const out: File[] = [];
  const walk = async (entry: FileSystemEntry, path: string): Promise<void> => {
    if (isJunk(path)) return;
    if (entry.isFile) {
      const file = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej));
      out.push(new File([file], path, { type: file.type, lastModified: file.lastModified }));
      Object.defineProperty(out[out.length - 1]!, "webkitRelativePath", { value: path });
      return;
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    // readEntries returns at most 100 entries per call
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
      if (batch.length === 0) break;
      for (const e of batch) await walk(e, `${path}/${e.name}`);
    }
  };
  for (const e of entries) await walk(e, e.name);
  // a single top folder is stripped (replace) or kept (add) by fromFileList
  return out;
}

// -------------------------------------------------------------- persistence --

let saveTimer: ReturnType<typeof setTimeout> | undefined;
let maxTimer: ReturnType<typeof setTimeout> | undefined;
let maxDue = 0;
/** Size of the dirty texts last written to the unload backup successfully */
let provenBackup = 0;
let saving = 0;
const storageError = ref("");
const BLOCKED_MESSAGE = "This browser is blocking storage, so files and settings won't be remembered.";
/** IndexedDB refused at start-up (site data blocked): work for this visit only, without retrying every save */
let storageBlocked = false;
/**
 * The stored workspace could not be read (too large, damaged, out of memory).
 * It is left in place so a later reload can try again: nothing is saved over
 * it until the user adds any content of their own (touch() clears this).
 */
let readFailed = false;
/** Set (synchronously) before a workspace write and cleared after it: left behind, the write never finished */
const UNREADABLE_MESSAGE = "Your last workspace could not be reopened (it may be too large for this browser). Open the files again to continue.";
const INCOMPLETE_EMPTY =
  "Your last workspace was not saved completely (it may be too large for this browser), so it could not be reopened. Open the files again to continue.";
const INCOMPLETE_OLDER = "Your latest workspace was not saved completely (it may be too large for this browser), so the last complete save was reopened.";
/**
 * The unload backup could not be written (localStorage blocked or full), so the
 * last unsaved second would be lost on a quick reload: save sooner instead.
 */
let backupFailed = false;
const MAX_WAIT = 1500;
const MAX_WAIT_NO_BACKUP = 400;

/**
 * Saves are announced to other tabs, which stop writing at once rather than at
 * their next save. The first slot's go out on "mdview", where tabs of older
 * builds listen (they take any newer revision there as their own workspace's);
 * other slots' on "mdview.v2", naming the slot.
 */
function makeChannel(name: string): BroadcastChannel | null {
  if (typeof BroadcastChannel === "undefined") return null;
  const c = new BroadcastChannel(name);
  (c as unknown as { unref?: () => void }).unref?.();
  return c;
}
const channels: Record<string, BroadcastChannel | null> = { mdview: makeChannel("mdview"), "mdview.v2": makeChannel("mdview.v2") };
for (const [name, c] of Object.entries(channels)) {
  if (!c) continue;
  c.onmessage = (e: MessageEvent<{ rev?: number; tab?: string; slot?: string }>) => {
    // a message on the old channel is always about the first slot (older builds do not name it)
    const about = name === "mdview" ? MAIN : e.data?.slot;
    if (about === slot && e.data?.tab !== TAB && (e.data?.rev ?? 0) > knownRev) markStale();
  };
}

function announce(k: SlotKeys, rev: number) {
  try {
    channels[k.channel]?.postMessage({ rev, tab: TAB, slot: k.slot });
  } catch {
    /* closed channel: the revision check in save() still protects storage */
  }
}

function markStale() {
  staleTab.value = true;
  cancelSave();
  dropUndo();
}

/** Read-check-write of the stored workspace must not interleave with another tab's */
function withLock<T>(k: SlotKeys, fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== "undefined" ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
  return locks?.request ? (locks.request(k.lock, fn) as Promise<T>) : fn();
}

/**
 * Save 400 ms after the last change, and in any case `maxWait` after the first
 * unsaved one: a second timer, set once and never pushed back, so a long burst
 * of typing (each key in a big document taking a while) still gets saved.
 * maxWait is 1.5 s while the unload backup can catch the last edits, and 400 ms
 * when it cannot: the edits are too big for it, or writing it failed.
 */
function scheduleSave() {
  if (staleTab.value || storageBlocked || readFailed) return;
  // decided on every change: an edit at the far end of a big document can make the backup too big mid-burst
  const covered = backupPossible();
  if (!covered && saving === 0) {
    // Nothing would catch this edit at unload (a multi-MB paste), and the
    // preview re-render that follows it can block the page for most of a
    // second, holding back any timer: save now, before that render (see
    // writeIssued). While a save is running, later edits wait for the timers
    // below, so a burst of keys does not queue one full save each.
    cancelSave();
    let release!: () => void;
    const p = new Promise<void>((r) => (release = r));
    const handedOver = () => {
      release();
      if (issued === p) issued = null;
    };
    issued = p;
    save(handedOver).finally(handedOver);
    return;
  }
  const maxWait = covered ? MAX_WAIT : MAX_WAIT_NO_BACKUP;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(runSave, 400);
  const due = Date.now() + maxWait;
  if (maxTimer === undefined || due < maxDue) {
    clearTimeout(maxTimer);
    maxTimer = setTimeout(runSave, maxWait);
    maxDue = due;
  }
}

/** Set while a save started at once by scheduleSave has not yet handed its data to IndexedDB */
let issued: Promise<void> | null = null;

/**
 * Resolves once the save just started has issued its IndexedDB write (or gave
 * up), null when none is starting. The editor holds back its preview render
 * until then: the write is copied out and committed before that long task runs.
 */
function writeIssued(): Promise<void> | null {
  return issued;
}

function runSave() {
  cancelSave();
  save();
}

function cancelSave() {
  clearTimeout(saveTimer);
  clearTimeout(maxTimer);
  saveTimer = undefined;
  maxTimer = undefined;
}

/**
 * Whether the unload backup could hold the current edits. Decided up front, so
 * the short wait applies before an unload finds out: the dirty texts are
 * measured on every change, and a real backup is written (and kept: it is
 * cleared by the next save) whenever they outgrow twice the size last proven
 * to fit, which also catches a full localStorage.
 */
/**
 * A document whose text in memory may not be what is stored: any edited one,
 * and one undone back to its original after the edit was saved (no longer
 * "edited", but storage still holds the edit).
 */
function unsaved(f: WsFile): boolean {
  if (f.kind !== "md") return false;
  if (f.dirty) return true;
  const base = storedTexts.get(f.path);
  return base !== undefined && base !== (f.text ?? "");
}

function backupPossible(): boolean {
  if (backupFailed || wsId !== storedWsId) return false;
  let size = 0;
  for (const f of files.value.values()) {
    if (!unsaved(f)) continue;
    const text = f.text ?? "";
    const base = storedTexts.get(f.path);
    if (base === undefined || text.length <= PATCH_FROM) size += text.length;
    else {
      // a big document goes into the backup as its changed spans: too many of them and it cannot
      const spans = diffSpans(base, text);
      if (!spans) return false;
      size += patchSize(spans);
    }
    if (size > BACKUP_MAX) return false;
  }
  if (size > 0 && size > provenBackup * 2) {
    if (!writeBackup()) return false;
    provenBackup = size;
  }
  return true;
}

/**
 * The tab is being hidden or closed. Start the save now, and since the browser
 * may drop an IndexedDB write that starts during unload, also put the edited
 * texts in localStorage, which writes synchronously; restore() merges them.
 * Only after restore() (before it the in-memory workspace is empty) and never
 * from a stale tab (its copy is older than what is stored).
 */
function flushSave() {
  if (!restored.value || staleTab.value) return;
  const pending = saveTimer !== undefined || maxTimer !== undefined;
  if (!pending && saving === 0) return; // storage is up to date
  writeBackup();
  if (pending) {
    cancelSave();
    save();
  }
}

/** Write the unload backup; false when it could not be (too big, or refused) */
function writeBackup(): boolean {
  // A replacing save has not landed: storage still holds the old workspace,
  // and these texts must not be applied to it. Without a backup a reload finds
  // the old workspace intact, with the notice that the write did not finish.
  if (wsId !== storedWsId) {
    lsRemove(K.backup);
    return false;
  }
  try {
    const texts: Record<string, string | TextPatch> = {};
    for (const f of files.value.values()) {
      if (!unsaved(f)) continue;
      const text = f.text ?? "";
      const base = storedTexts.get(f.path);
      // a big document: only the edit since it was last stored (typically a few keys)
      // (too many spans: the full text, which then usually does not fit and the wait was short)
      texts[f.path] = (base !== undefined && text.length > PATCH_FROM ? makePatch(base, text) : null) ?? text;
    }
    if (Object.keys(texts).length === 0) return true;
    const now = Date.now();
    const json = JSON.stringify({ id: wsId, rev: knownRev, tab: TAB, savedAt: now, files: texts } satisfies Backup);
    // too big for a synchronous write: these edits rely on the IndexedDB save alone (scheduleSave saves sooner)
    if (json.length > BACKUP_MAX) {
      lsRemove(K.backup);
      return false;
    }
    if (lsSet(K.backup, json)) {
      backupWrittenAt = now;
      return true;
    }
    // refused (full or blocked): from now on save without the 1.5 s grace
    lsRemove(K.backup);
    backupFailed = true;
    return false;
  } catch {
    backupFailed = true;
    return false;
  }
}

function readBackup(k: SlotKeys = K): Backup | null {
  try {
    const raw = lsGet(k.backup);
    const b = raw ? (JSON.parse(raw) as Backup) : null;
    return b && typeof b.rev === "number" && b.files && typeof b.files === "object" ? b : null;
  } catch {
    return null;
  }
}

function clearBackup(k: SlotKeys = K) {
  lsRemove(k.backup);
}

/** The save started last (undoClose waits for it) */
let lastSave: Promise<void> = Promise.resolve();
function save(onIssued?: () => void): Promise<void> {
  lastSave = saveNow(onIssued);
  return lastSave;
}

async function saveNow(onIssued?: () => void) {
  if (staleTab.value) return;
  const k = K;
  const record: StoredWorkspace = {
    files: [...files.value.values()],
    current: current.value,
    label: label.value,
    baseUrl: baseUrl.value,
    savedAt: Date.now(),
    id: wsId,
  };
  storedCurrent = record.current;
  const gen = generation;
  const closesAtStart = closes;
  const switchesAtStart = switches;
  saving++;
  try {
    if (gen === contentGen) {
      // only the shown document changed: no revision, no announcement
      const put = idbSet(k.cur, record.current);
      onIssued?.();
      await put;
      storageError.value = "";
      return;
    }
    await withLock(k, async () => {
      const meta = (await idbGet(k.rev)) as RevMeta | undefined;
      // the workspace this was saving has been closed since: storage must stay forgotten
      if (closes !== closesAtStart) return;
      // another tab wrote after we loaded: writing now would throw its work away
      if ((meta?.rev ?? 0) > knownRev) return markStale();
      const rev = Math.max(meta?.rev ?? 0, knownRev) + 1;
      // a big write can take seconds; closing the tab meanwhile (or a full disk) loses it without a trace
      lsSet(k.saving, JSON.stringify({ rev, tab: TAB, id: record.id }));
      // nothing open: no record at all (a deleted workspace leaves none behind), only the newer revision
      const put = record.files.length
        ? idbSetMany([
            [k.data, { ...record, rev }],
            [k.rev, { rev, tab: TAB, label: record.label, name: givenName(k.slot), files: record.files.length, size: sizeOf(record.files) } satisfies RevMeta],
          ])
        : idbDel(k.data).then(() => idbSetMany([[k.rev, { rev, tab: TAB } satisfies RevMeta]]));
      onIssued?.();
      await put;
      lsRemove(k.saving);
      noteSaved(k, record);
      announce(k, rev);
      // (a switch waits for saves; should one have overtaken this, the state now is another workspace's)
      if (switches !== switchesAtStart) return;
      knownRev = rev;
      contentGen = gen;
      storedWsId = record.id!;
      storedTexts.clear();
      for (const f of record.files) if (f.kind === "md") storedTexts.set(f.path, f.text ?? "");
      // only a save at least as new as the backup replaces it: a save that was
      // already running when the tab was hidden finishes with older text
      if (backupWrittenAt < record.savedAt!) clearBackup(k);
    });
    if (switches === switchesAtStart) storageError.value = "";
  } catch (e) {
    // failing for a workspace closed (or left) since: nothing to report
    if (closes !== closesAtStart || switches !== switchesAtStart) return;
    storageError.value = storageBlocked
      ? BLOCKED_MESSAGE
      : /quota/i.test(String(e))
        ? "Browser storage is full: these files will not be remembered after you close the tab. Deleting a workspace you no longer need makes room."
        : "These files could not be saved in the browser and will not be remembered.";
  } finally {
    saving--;
  }
}

/** The slot the running (or last) restore reads: a switch while it ran is not its business */
let restoredSlot = "";
/** Load the stored workspace (and any unsaved edits backed up at unload). Opening files waits for it. */
function restore(): Promise<void> {
  restoring ??= doRestore().finally(() => (restoring = null));
  return restoring;
}

async function doRestore() {
  const k = K;
  restoredSlot = k.slot;
  const gen = generation;
  try {
    // Under the lock, stored data and the saving marker together: a save running
    // in another tab finishes first, and none can start (and set its marker)
    // between the two reads, so its marker is not mistaken for a lost write.
    // Tombstones kept in IndexedDB (localStorage refused them), read before the
    // lock: that database is a fallback, bounded in time (see closedDb), and
    // must not hold the workspace lock (other tabs' saves) while it is slow.
    // A close after this read is that tab's own to finish.
    // (the second slots' database is shared: only this slot's are its business)
    const inIdb = (await readClosed<Tombstone>(k.closedDb).catch(() => [] as Tombstone[])).filter((t) => (t.slot ?? MAIN) === k.slot);
    const [data, meta, lastShown, marker] = await withLock(k, async () => {
      let [d, m, c] = (await idbGetMany([k.data, k.rev, k.cur])) as [StoredWorkspace | undefined, RevMeta | undefined, string | null | undefined];
      const tombs = [...readTombstones(k), ...inIdb.filter((t) => Array.isArray(t.ids) && typeof t.rev === "number")];
      if (tombs.length) {
        // a closed workspace whose delete never ran (the tab went away first): finish it
        if (d && isClosed(tombs, d.id, m)) {
          await idbDel(k.data);
          d = undefined;
          c = undefined;
        }
        if (closedMarker(k, tombs)) lsRemove(k.saving);
        // their records are gone (or are another tab's newer save): nothing left to guard
        writeTombstones(k, []);
        // only those read (one another tab is writing now stays), and outside the lock
        if (inIdb.length)
          void removeClosed(
            inIdb.map((t) => t.key),
            k.closedDb,
          ).catch(() => {});
      }
      let mk: { rev?: number } | null = null;
      try {
        mk = JSON.parse(lsGet(k.saving) ?? "null") as { rev?: number } | null;
      } catch {
        /* damaged marker: ignore */
      }
      return [d, m, c, mk] as const;
    });
    knownRev = meta?.rev ?? data?.rev ?? 0;
    // a write newer than what is stored started and never finished: say so rather than open silently
    if (marker && (marker.rev ?? 0) > knownRev) storageError.value = data?.files?.length ? INCOMPLETE_OLDER : INCOMPLETE_EMPTY;
    // Edits backed up at unload apply when nothing newer was stored since: either
    // no save followed them, or only the same tab's own saves did (possibly
    // dropped mid-unload: savedAt tells). Another tab's later save wins.
    const backup = readBackup(k);
    // ...and only to the workspace it was made from (a replace may not have been stored)
    wsId = storedWsId = data?.id ?? "";
    const fresh = backup && (backup.id ?? "") === wsId && (backup.rev === knownRev || (meta?.tab === backup.tab && backup.savedAt >= (data?.savedAt ?? 0)));
    const extra = fresh ? backup.files : null;
    if (backup && !extra) clearBackup(k);
    const list = (data?.files ?? []).map(typedByPath);
    storedTexts.clear();
    for (const f of list) if (f.kind === "md") storedTexts.set(f.path, f.text ?? "");
    if (extra) {
      const byPath = new Map(list.map((f, i) => [f.path, i]));
      for (const [path, entry] of Object.entries(extra)) {
        const p = normalize(path);
        if (!p) continue;
        const i = byPath.get(p);
        const cur = i === undefined ? undefined : list[i]!;
        // a patch applies only to the very text it was made from
        const text = typeof entry === "string" ? entry : cur?.kind === "md" && cur.text !== undefined ? applyPatch(cur.text, entry) : undefined;
        if (typeof text !== "string") continue;
        if (i === undefined) list.push({ path: p, kind: "md", text, size: text.length, dirty: true });
        else if (cur!.kind === "md" && cur!.text !== text) list[i] = { ...cur!, text, size: text.length, dirty: true };
      }
    }
    if (list.length) {
      // display copies are not stored; derive them again from the originals
      const shown = await Promise.all(list.map(displayCopy));
      if (generation !== gen) {
        // the workspace changed while this ran: the user's action wins, and storage follows it
        scheduleSave();
        throw new Error("superseded");
      }
      revokeAll();
      files.value = new Map(list.map((f) => [f.path, f]));
      // a stored document without edits is its own original; one merged from the
      // backup has its stored text as the original only if that had no edits
      for (const f of data?.files ?? [])
        if (f.kind === "md" && !f.dirty && typeof f.text === "string" && files.value.has(f.path)) cleanTexts.set(f.path, f.text);
      structure.value++;
      list.forEach((f, i) => {
        const v = shown[i];
        if (v) views.set(f.path, v);
      });
      label.value = data?.label ?? "";
      baseUrl.value = data?.baseUrl;
      const want = typeof lastShown === "string" && files.value.has(lastShown) ? lastShown : data?.current;
      current.value = want && files.value.has(want) ? want : (pickEntry([...files.value.keys()]) ?? null);
      storedCurrent = current.value;
      // what was just loaded is what is stored: not a change to save (the merged backup below is)
      contentGen = extra ? -1 : generation;
      // the backed-up edits go into IndexedDB properly now
      if (extra) scheduleSave();
      // a workspace stored before there was a list (or by an older build): listed now
      if (!wsEntries.value.some((e) => e.id === k.slot))
        updateEntry(k.slot, {
          // a name given by hand is kept in the revision record (a rebuilt list keeps it)
          name: meta?.name || label.value,
          auto: !meta?.name,
          files: list.length,
          size: list.reduce((n, f) => n + (f.blob?.size ?? f.size ?? 0), 0),
          // the sample opened before there was a list: opening the sample again comes back to it
          ...(label.value === "Sample workspace" ? { sample: true } : {}),
        });
    }
  } catch (e) {
    // blocked or broken storage: start empty and say once that nothing will be remembered
    if ((e as Error)?.message !== "superseded") {
      if ((e as Error)?.name === "SecurityError" || !hasLocalStorage()) {
        storageBlocked = true;
        blocked.value = true;
        storageError.value = BLOCKED_MESSAGE;
      } else {
        // too large, damaged or out of memory: keep it stored for a later try, and say so
        readFailed = true;
        storageError.value = UNREADABLE_MESSAGE;
        // what is stored is unknown: no backup until this tab has stored its own workspace
        storedWsId = "\u0000unreadable";
        // its small revision record still reads: files opened later are saved as the next revision, not refused as stale
        knownRev = ((await idbGet(k.rev).catch(() => undefined)) as RevMeta | undefined)?.rev ?? knownRev;
      }
    }
  }
  // listed with files, found empty (an older build's tab closed it): the list says so now
  const listedAs = wsEntries.value.find((e) => e.id === slot);
  if (restoredSlot === slot && files.value.size === 0 && listedAs?.files) updateEntry(slot, { files: 0, size: 0 });
  // without localStorage there is no unload backup: save sooner
  if (!hasLocalStorage()) backupFailed = true;
  restored.value = true;
  void recoverList();
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
}

// ------------------------------------------------------------------ exports --

function download(name: string, data: Blob) {
  const a = document.createElement("a");
  // octet-stream: the URL is for saving only. An original SVG (or HTML) blob must
  // never be a document this origin could navigate to and run.
  a.href = URL.createObjectURL(new Blob([data], { type: "application/octet-stream" }));
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

async function zipAll(): Promise<Blob> {
  // no prototype: files named "__proto__" or "toString" are ordinary keys
  const entries: Record<string, Uint8Array> = Object.create(null);
  const lower = new Set<string>();
  for (const f of files.value.values()) {
    // never write "..", a leading "/" or an empty name, whatever got into the workspace
    // case-insensitive: "README.md" and "readme.md" would be one file once unzipped on macOS or Windows
    const path = uniquePath(normalize(f.path), (p) => lower.has(clashKey(p)));
    if (!path) continue;
    lower.add(clashKey(path));
    entries[path] = f.kind === "md" ? strToU8(f.text ?? "") : new Uint8Array(await f.blob!.arrayBuffer());
  }
  return new Blob([zipSync(entries, { level: 6 }) as BlobPart], { type: "application/zip" });
}

function markClean(only?: string[]) {
  for (const [p, f] of files.value)
    if (!only || only.includes(p)) {
      if (f.kind === "md") cleanTexts.set(p, f.text ?? "");
      if (f.dirty) files.value.set(p, { ...f, dirty: false });
    }
  touch();
  scheduleSave();
}

/** Put an image into the workspace at `path` (used by missing-image slots and editor paste) */
async function addImage(path: string, file: File | Blob) {
  const p = normalize(path);
  // typed by the path it is stored under, never by file.type (an SVG dropped on "pic.png" is not trusted as SVG)
  const blob = new Blob([await file.arrayBuffer()], { type: mimeOf(p) });
  await addFiles([{ path: p, kind: "image", blob, size: blob.size }], { open: current.value ?? undefined });
}

/** The name the workspace shown had while listed (see workspaceName) */
const lastName = reactive({ slot: "", name: "" });
watch(
  () => wsEntries.value.find((e) => e.id === activeSlot.value),
  (e) => {
    if (e) Object.assign(lastName, { slot: e.id, name: displayName(e, label.value) });
    else if (lastName.slot !== activeSlot.value) Object.assign(lastName, { slot: "", name: "" });
  },
  { immediate: true },
);

export function useWorkspace() {
  const paths = computed(() => sortPaths([...files.value.keys()]));
  const mdPaths = computed(() => paths.value.filter(isMarkdown));
  const currentFile = computed(() => (current.value ? (files.value.get(current.value) ?? null) : null));
  const dirtyCount = computed(() => [...files.value.values()].filter((f) => f.dirty).length);
  const imageCount = computed(() => paths.value.filter(isImage).length);
  const entry = computed(() => wsEntries.value.find((e) => e.id === activeSlot.value));
  const workspaceName = computed(() => {
    // deleted in another tab (this one is out of date): still called what the user named it
    if (!entry.value && lastName.slot === activeSlot.value) return lastName.name;
    return displayName(entry.value, label.value);
  });
  return {
    files,
    paths,
    mdPaths,
    current,
    currentFile,
    label,
    baseUrl,
    restored,
    status,
    storageError,
    dirtyCount,
    imageCount,
    urlFor,
    addFiles,
    addImage,
    open,
    removeFile,
    updateText,
    closeAll,
    closeWorkspace,
    deleteWorkspace,
    switchTo,
    newWorkspace,
    renameWorkspace,
    openAsWorkspace,
    /** This tab's workspace (its slot id) */
    slot: activeSlot,
    workspaces: wsEntries,
    entry,
    workspaceName,
    storageBlocked: blocked,
    /** The list of workspaces could not be saved (localStorage full) */
    listUnsaved,
    undoClose,
    canUndoClose,
    dropUndo,
    confirmDiscard,
    flushSave,
    writeIssued,
    staleTab,
    structure,
    /** For tests: the wait an edit made now would get (400 ms when no unload backup could hold it) */
    _saveMaxWait: () => (backupPossible() ? MAX_WAIT : MAX_WAIT_NO_BACKUP),
    /** Resolves once a running restore() has finished (at once if none is running) */
    ready: () => restoring ?? Promise.resolve(),
    fromFileList,
    fromDataTransfer,
    restore,
    download,
    zipAll,
    markClean,
    has: (p: string) => files.value.has(p),
    basename,
    join,
  };
}

// keep the current document in the address bar when it changes for other reasons
if (typeof window !== "undefined") {
  watch(current, (c) => {
    if (c !== storedCurrent) scheduleSave();
  });
  // typing saves 400 ms later; closing or hiding the tab in that window must not lose it
  window.addEventListener("pagehide", flushSave);
  window.addEventListener("beforeunload", (e) => {
    flushSave();
    // an undone close still being written, or a close not yet certain: ask before it is undone by the reload
    if (undoSaving || closeUnsure > 0) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushSave();
  });
}
