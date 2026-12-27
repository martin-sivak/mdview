// The open files, the current document, and their persistence in IndexedDB.
import { computed, reactive, ref, shallowRef, triggerRef, watch } from "vue";
import { get as idbGet, set as idbSet, del as idbDel } from "idb-keyval";
import { zipSync, strToU8 } from "fflate";
import { basename, extname, isImage, isMarkdown, join, mimeOf, normalize } from "~/utils/md/paths";
import { isJunk, kindOf, makeFile, pickEntry, readZip, sortPaths, LIMITS, type WsFile } from "~/utils/md/vfs";
import { sanitizeSvg } from "~/utils/md/render";

const files = shallowRef(new Map<string, WsFile>());
const current = ref<string | null>(null);
const label = ref("");
const baseUrl = ref<string | undefined>(undefined);
const restored = ref(false);
const status = reactive({ busy: false, message: "" });
const urls = new Map<string, string>();

const IDB_KEY = "mdview.workspace.v1";

function touch() {
  triggerRef(files);
}

function revokeAll() {
  for (const u of urls.values()) URL.revokeObjectURL(u);
  urls.clear();
}

/** Blob URL of an image (SVGs are sanitised first so opening one cannot run script) */
function urlFor(path: string): string | undefined {
  const f = files.value.get(path);
  if (!f?.blob) return undefined;
  let u = urls.get(path);
  if (!u) {
    u = URL.createObjectURL(f.blob);
    urls.set(path, u);
  }
  return u;
}

async function prepare(f: WsFile): Promise<WsFile> {
  if (f.blob && extname(f.path) === "svg") {
    const clean = sanitizeSvg(await f.blob.text());
    return { ...f, blob: new Blob([clean], { type: "image/svg+xml" }) };
  }
  return f;
}

async function addFiles(list: WsFile[], opts: { replace?: boolean; label?: string; open?: string; baseUrl?: string } = {}) {
  const prepared = await Promise.all(list.filter((f) => !isJunk(f.path)).map(prepare));
  if (opts.replace) {
    revokeAll();
    files.value = new Map();
    baseUrl.value = undefined;
  }
  for (const f of prepared) {
    const old = urls.get(f.path);
    if (old) {
      URL.revokeObjectURL(old);
      urls.delete(f.path);
    }
    files.value.set(f.path, f);
  }
  if (opts.baseUrl !== undefined) baseUrl.value = opts.baseUrl;
  if (opts.label !== undefined) label.value = opts.label;
  touch();
  const target = opts.open ?? (opts.replace || !current.value ? pickEntry(prepared.map((f) => f.path)) : undefined);
  if (target) open(target);
  scheduleSave();
}

function open(path: string, hash = "") {
  if (!files.value.has(path)) return;
  current.value = path;
  const h = `#/${encodeURI(path)}${hash ? "#" + encodeURIComponent(hash) : ""}`;
  if (location.hash !== h) history.pushState(null, "", h);
}

function removeFile(path: string) {
  const u = urls.get(path);
  if (u) URL.revokeObjectURL(u);
  urls.delete(path);
  files.value.delete(path);
  touch();
  if (current.value === path) current.value = pickEntry([...files.value.keys()]) ?? null;
  scheduleSave();
}

function updateText(path: string, text: string) {
  const f = files.value.get(path);
  if (!f || f.text === text) return;
  files.value.set(path, { ...f, text, size: text.length, dirty: true });
  touch();
  scheduleSave();
}

async function closeAll() {
  revokeAll();
  files.value = new Map();
  current.value = null;
  label.value = "";
  baseUrl.value = undefined;
  history.replaceState(null, "", location.pathname);
  await idbDel(IDB_KEY).catch(() => {});
}

// ------------------------------------------------------------ reading input --

async function fromFileList(list: File[], prefix = ""): Promise<{ files: WsFile[]; skipped: string[] }> {
  const out: WsFile[] = [];
  const skipped: string[] = [];
  for (const file of list) {
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    const path = normalize(prefix + rel);
    if (isJunk(path)) continue;
    if (file.size > LIMITS.file && extname(path) !== "zip") {
      skipped.push(`${path} (too large)`);
      continue;
    }
    if (extname(path) === "zip") {
      const several = list.filter((f) => extname(f.name) === "zip").length > 1 || list.length > 1;
      const r = await readZip(new Uint8Array(await file.arrayBuffer()), several ? path.replace(/\.zip$/i, "") + "/" : "");
      out.push(...r.files);
      skipped.push(...r.skipped);
      continue;
    }
    if (kindOf(path) === "other" && file.size > 8 * 1024 * 1024) {
      skipped.push(`${path} (not Markdown or an image)`);
      continue;
    }
    out.push(makeFile(path, new Uint8Array(await file.arrayBuffer())));
  }
  return { files: out, skipped };
}

/** Walk dropped folders (DataTransferItem.webkitGetAsEntry) */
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
  // a single dropped folder: its contents become the workspace root
  if (entries.length === 1 && entries[0]!.isDirectory) {
    const root = entries[0]!.name + "/";
    return out.map((f) => {
      const p = (f as File & { webkitRelativePath: string }).webkitRelativePath.slice(root.length);
      const nf = new File([f], p, { type: f.type });
      Object.defineProperty(nf, "webkitRelativePath", { value: p });
      return nf;
    });
  }
  return out;
}

// -------------------------------------------------------------- persistence --

let saveTimer: ReturnType<typeof setTimeout> | undefined;
const storageError = ref("");

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 400);
}

async function save() {
  const list = [...files.value.values()];
  try {
    await idbSet(IDB_KEY, { files: list, current: current.value, label: label.value, baseUrl: baseUrl.value, savedAt: Date.now() });
    storageError.value = "";
  } catch (e) {
    storageError.value = /quota/i.test(String(e)) ? "Browser storage is full: these files will not be remembered after you close the tab." : "These files could not be saved in the browser and will not be remembered.";
  }
}

async function restore() {
  try {
    const data = (await idbGet(IDB_KEY)) as { files: WsFile[]; current: string | null; label: string; baseUrl?: string } | undefined;
    if (data?.files?.length) {
      files.value = new Map(data.files.map((f) => [f.path, f]));
      label.value = data.label ?? "";
      baseUrl.value = data.baseUrl;
      current.value = data.current && files.value.has(data.current) ? data.current : (pickEntry([...files.value.keys()]) ?? null);
    }
  } catch {
    /* private mode or blocked storage: start empty */
  }
  restored.value = true;
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
}

// ------------------------------------------------------------------ exports --

function download(name: string, data: Blob) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(data);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

async function zipAll(): Promise<Blob> {
  const entries: Record<string, Uint8Array> = {};
  for (const f of files.value.values()) {
    entries[f.path] = f.kind === "md" ? strToU8(f.text ?? "") : new Uint8Array(await f.blob!.arrayBuffer());
  }
  return new Blob([zipSync(entries, { level: 6 }) as BlobPart], { type: "application/zip" });
}

function markClean(only?: string[]) {
  for (const [p, f] of files.value) if (f.dirty && (!only || only.includes(p))) files.value.set(p, { ...f, dirty: false });
  touch();
  scheduleSave();
}

/** Put an image into the workspace at `path` (used by missing-image slots and editor paste) */
async function addImage(path: string, file: File | Blob) {
  const p = normalize(path);
  const blob = new Blob([await file.arrayBuffer()], { type: file.type || mimeOf(p) });
  await addFiles([{ path: p, kind: "image", blob, size: blob.size }], { open: current.value ?? undefined });
}

export function useWorkspace() {
  const paths = computed(() => sortPaths([...files.value.keys()]));
  const mdPaths = computed(() => paths.value.filter(isMarkdown));
  const currentFile = computed(() => (current.value ? (files.value.get(current.value) ?? null) : null));
  const dirtyCount = computed(() => [...files.value.values()].filter((f) => f.dirty).length);
  const imageCount = computed(() => paths.value.filter(isImage).length);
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
  watch(current, () => scheduleSave());
}
