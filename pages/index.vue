<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { basename, dirname, docHash, isImage, isMarkdown, join, normalize, parseDocHash, relativeTo, stem } from "~/utils/md/paths";
import { displayText, displayUrl, loadRemote, parseTarget } from "~/utils/md/remote";
import { sampleFiles } from "~/utils/md/sample";
import { lsGet } from "~/utils/md/storage";
import type { Rendered } from "~/utils/md/render";
import type { LinkReport } from "~/utils/md/links";
import { toggleTaskLine, type Heading } from "~/utils/md/plugins";
import { FAQ } from "~/utils/faq";
import type { WsFile } from "~/utils/md/vfs";

const ws = useWorkspace();
const { settings, features, css } = useSettings();
const colorMode = useColorMode();
const dark = computed(() => colorMode.value === "dark");

// ------------------------------------------------------------------ state ---
const editing = ref(false);
const panel = ref<null | "style" | "syntax" | "view">(null);
const searchOpen = ref(false);
const openMode = ref<null | "url" | "paste">(null);
const remote = ref({ busy: false, progress: "", error: "" });
const lightbox = ref<{ src: string | null; alt: string }>({ src: null, alt: "" });
const treeDrawer = ref(false);
const dragging = ref(false);
const dropZone = ref<"replace" | "add">("replace");
// the storage notice can be dismissed; a different message shows again
const dismissedStorage = ref("");
const toasts = ref<{ id: number; text: string; key?: string }[]>([]);
const headings = ref<Heading[]>([]);
const words = ref(0);
const docTitle = ref("");
const report = ref<LinkReport | null>(null);
const version = ref(0);
const renderTick = ref(0);
const pendingHash = ref<string | null>(null);
const touring = ref(false);

const docView = ref<{
  root: HTMLElement | null;
  scrollToHash: (h: string) => void;
  scrollToLine: (l: number) => void;
  whenSettled: () => Promise<void>;
} | null>(null);
const scroller = ref<HTMLElement | null>(null);
const editButton = ref<HTMLElement | null>(null);
const treeButton = ref<HTMLElement | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const folderInput = ref<HTMLInputElement | null>(null);

const hasFiles = computed(() => ws.files.value.size > 0);
const file = ws.currentFile;
const dirtySet = computed(() => new Set([...ws.files.value.values()].filter((f) => f.dirty).map((f) => f.path)));
const crumbs = computed(() => (ws.current.value ? ws.current.value.split("/") : []));

// files added or removed re-wire the page's links and images; a keystroke does not
watch(ws.structure, () => version.value++);

// (the browser bar colour follows the theme in plugins/theme-color.client.ts)
useHead({
  title: () => (docTitle.value ? `${docTitle.value} · mdview` : "mdview: Markdown viewer in your browser"),
});
// The landing page's FAQ as structured data, from the same list it shows
// (EmptyState.vue). Here and not in nuxt.config: /guide has no FAQ on it.
useHead({
  script: [
    {
      type: "application/ld+json",
      innerHTML: JSON.stringify({
        "@context": "https://schema.org",
        "@type": "FAQPage",
        "@id": "https://mdview.martin-sivak.com/#faq",
        mainEntity: FAQ.map(({ q, a }) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
      }),
    },
  ],
});
// The document styles live in a <style> element of our own: through useHead an
// empty stylesheet (the default preset) left the previous preset's CSS in place
let userStyle: HTMLStyleElement | null = null;
watch(
  css,
  (v) => {
    if (typeof document === "undefined") return;
    userStyle ??= Object.assign(document.createElement("style"), { id: "mdview-user-styles" });
    if (!userStyle.isConnected) document.head.appendChild(userStyle);
    userStyle.textContent = v;
  },
  { immediate: true },
);

let toastId = 0;
/** A toast with a key replaces any older toast of that key ("Workspace restored" twice) */
function toast(text: string, ms = 3200, key?: string) {
  const id = ++toastId;
  if (key) toasts.value = toasts.value.filter((t) => t.key !== key);
  toasts.value.push({ id, text, key });
  setTimeout(() => (toasts.value = toasts.value.filter((t) => t.id !== id)), ms);
}

// ---------------------------------------------------------------- opening ---
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** "2 documents, 1 image and 3 other files", by what the files actually are */
function describeKinds(kinds: string[]): string {
  const md = kinds.filter((k) => k === "md").length;
  const img = kinds.filter((k) => k === "image").length;
  const other = kinds.length - md - img;
  const parts = [md && plural(md, "document"), img && plural(img, "image"), other && plural(other, other === kinds.length ? "file" : "other file")].filter(
    Boolean,
  ) as string[];
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : (parts[0] ?? "nothing");
}

async function ingest(list: File[], replace: boolean) {
  if (list.length === 0) return;
  // files chosen now win over a link still downloading: without this the
  // fetch landed afterwards and replaced what was just opened
  if (urlRequest) cancelOpenUrl();
  ws.status.busy = true;
  try {
    // dropped on the start screen while the stored workspace is still loading: decide against what it restores
    await ws.ready();
    // let "Reading files…" paint before reading and the first render block the page
    await nextTick();
    await new Promise<void>((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    const { files, skipped, skippedCount, label, renamedFolders } = await ws.fromFileList(list, { add: !replace });
    if (files.length === 0) {
      toast(skippedCount ? "Nothing in that could be opened" : "No files in what you opened");
    } else {
      // files without a document (images dropped alone) are added to the open workspace
      const asReplace = replace && (files.some((f) => f.kind === "md") || !hasFiles.value);
      // opened (not added): a workspace of its own, unless the one shown is empty
      const res = asReplace ? await openAsWorkspace(files, { label }) : await ws.addFiles(files, {});
      if (!res) return; // stayed (edits that could not be saved)
      editing.value = false;
      revealDocument();
      if (asReplace && !files.some((f) => f.kind === "md")) toast(`Opened ${describeKinds(files.map((f) => f.kind))}, no Markdown document among them`, 6000);
      else if (!asReplace) {
        // folders placed as "docs (2)" and files added as "name (2).md" both count
        const renames = [renamedFolders && plural(renamedFolders, "folder"), res.renamed && plural(res.renamed, "file")].filter(Boolean).join(" and ");
        toast(`Added ${describeKinds(files.map((f) => f.kind))}${renames ? `; ${renames} renamed rather than replace open ones` : ""}`, renames ? 6000 : 3200);
      }
    }
    if (skippedCount)
      toast(
        `Skipped ${skippedCount}: ${skipped
          .slice(0, 3)
          .map((n) => displayText(n, 60))
          .join(", ")}${skipped.length > 3 ? "…" : ""}`,
        6000,
      );
  } catch (e) {
    // messages can quote a file name from the dropped files
    toast(displayText((e as Error).message || "Could not open that", 160));
  } finally {
    // the new document renders on the next tick: keep the notice up through it
    await nextTick();
    ws.status.busy = false;
  }
}

function pickFiles() {
  fileInput.value?.click();
}
function pickFolder() {
  folderInput.value?.click();
}
async function onFileInput(e: Event) {
  const input = e.target as HTMLInputElement;
  const list = Array.from(input.files ?? []);
  input.value = "";
  await ingest(list, true);
}

async function openSample(tour = false) {
  // false: there were unsaved edits and the user chose to keep them
  if ((await openAsWorkspace(sampleFiles(), { label: "Sample workspace", sample: true })) === false) return;
  editing.value = false;
  panel.value = null;
  focusDocument();
  if (tour || !lsGet("mdview.tour.done")) startTour();
}
// The last file removed (or everything closed) swaps the workspace for the
// landing page, taking the focused element with it: start again on its first
// button rather than on <body>
watch(hasFiles, async (has) => {
  if (has) return;
  await nextTick();
  const a = document.activeElement;
  if (!a || a === document.body || !a.isConnected) document.querySelector<HTMLElement>("main button")?.focus();
});
// On a phone, Settings and the file drawer cover the document: one opened
// from search, paste, a link or a file pick would change unseen behind them.
// Close both and put focus on the document. A timeout, so this lands after a
// closing dialog has handed focus back to its own button.
function revealDocument() {
  if (!settingsSheet.value && !drawerSheet.value) return;
  panel.value = null;
  treeDrawer.value = false;
  setTimeout(() => scroller.value?.focus({ preventScroll: true }), 0);
}
// The landing page's button that opened the sample is gone once files are
// open, and focus fell to <body>: put it on the document so the keyboard can
// scroll it right away
async function focusDocument() {
  await nextTick();
  const a = document.activeElement;
  // gone, or hidden (the drawer below lg is only display:none when the file
  // list setting is on, so its focused row stays connected but invisible)
  if (!a || a === document.body || !a.isConnected || (a as HTMLElement).offsetParent === null) scroller.value?.focus({ preventScroll: true });
}
function startTour() {
  panel.value = null;
  editing.value = false;
  // the tour needs a document on screen
  if (!hasFiles.value) {
    openSample(true);
    return;
  }
  setTimeout(() => (touring.value = true), 350);
}

/**
 * Ask before a link replaces the open workspace: only where it would, with
 * browser storage blocked (one workspace only). Otherwise a link opens as a
 * workspace of its own and nothing open is lost. Asked before fetching rather
 * than leaving it to addFiles: a download can take seconds and a question
 * popping up after it reads as unprompted.
 */
function confirmReplace(url: string, fromDialog: boolean): boolean {
  if (!ws.storageBlocked.value) return true;
  const n = ws.dirtyCount.value;
  if (n) return confirm(`${n} edited file${n === 1 ? " has" : "s have"} not been downloaded. Open the link anyway? Your edits will be lost.`);
  // only the parsed host and path are shown: the raw ?url= value can carry
  // newlines and invisible characters that would rewrite this question
  if (!fromDialog && hasFiles.value) return confirm(`Open ${displayUrl(url)}? It replaces the files open now.`);
  return true;
}

/**
 * Open files as a workspace of their own (see useWorkspace.openAsWorkspace).
 * When that left another workspace, say where it went.
 */
async function openAsWorkspace(files: WsFile[], opts: { label?: string; open?: string; baseUrl?: string; sample?: boolean }) {
  const from = ws.slot.value;
  const hadFiles = hasFiles.value;
  // going back to the sample's own workspace is not a new one
  const backToSample = !!opts.sample && ws.workspaces.value.some((e) => e.sample);
  const res = await ws.openAsWorkspace(files, opts);
  if (res && hadFiles && ws.slot.value !== from && !backToSample) toast("Opened as a new workspace. The one before is in the workspace menu.", 4500, "ws");
  return res;
}

// Only the newest request may finish: closing the dialog aborts it, and a
// request that was overtaken by another one is ignored when it resolves.
let urlRequest: AbortController | null = null;
let urlSeq = 0;
function cancelOpenUrl() {
  urlRequest?.abort();
  urlRequest = null;
  urlSeq++;
  remote.value = { busy: false, progress: "", error: "" };
}
function closeOpenDialog() {
  cancelOpenUrl();
  openMode.value = null;
}

async function openUrl(url: string, from: "dialog" | "external" = "external") {
  // a link that cannot be opened is reported before anything is asked, so
  // correcting a typo does not mean answering "close everything?" each time
  try {
    parseTarget(url);
  } catch (e) {
    if (!openMode.value) openMode.value = "url";
    remote.value = { busy: false, progress: "", error: (e as Error).message };
    return;
  }
  // asked before fetching: the dialog is modal while it loads, so nothing can
  // be edited between the question and the replacement
  if (!confirmReplace(url, from === "dialog")) return;
  urlRequest?.abort();
  const ctrl = (urlRequest = new AbortController());
  const seq = ++urlSeq;
  const stale = () => ctrl.signal.aborted || seq !== urlSeq;
  remote.value = { busy: true, progress: "", error: "" };
  if (!openMode.value) openMode.value = "url";
  try {
    const r = await loadRemote(
      url,
      fetch,
      (done, total) => {
        if (!stale()) remote.value.progress = `Fetched ${done} of ${total} files…`;
      },
      ctrl.signal,
    );
    if (stale()) return;
    // already asked above, before the download: confirmed skips addFiles'
    // own question so it is not asked twice
    const added = await openAsWorkspace(r.files, { label: r.label, baseUrl: r.baseUrl ?? "", open: r.entry });
    if (added === false) {
      remote.value.busy = false;
      return;
    }
    editing.value = false;
    openMode.value = null;
    revealDocument();
    if (r.skipped.length)
      toast(
        `Skipped ${r.skipped.length}: ${r.skipped
          .slice(0, 3)
          .map((n) => displayText(n, 70))
          .join(", ")}${r.skipped.length > 3 ? "…" : ""}`,
        6000,
      );
    remote.value.busy = false;
  } catch (e) {
    if (stale()) return;
    // the message can quote entry names from the fetched zip or repository
    remote.value = { busy: false, progress: "", error: displayText((e as Error).message, 300) };
  } finally {
    if (urlRequest === ctrl) urlRequest = null;
  }
}

async function openPasted(text: string, name: string) {
  // the name is typed by the user: no "..", leading "/" or missing extension ("../../x.md" made a ".." folder and a traversal entry in zips)
  let path = normalize(name) || "Pasted.md";
  if (!isMarkdown(path)) path += ".md";
  // an existing name becomes "Pasted (2).md" (addFiles never overwrites)
  const res = await ws.addFiles([{ path, kind: "md", text, size: text.length, dirty: true }], { label: hasFiles.value ? undefined : "Pasted" });
  if (res && res.paths[0]) ws.open(res.paths[0]);
  openMode.value = null;
  if (res) revealDocument();
}

// ---------------------------------------------------------- drag and drop ---
let dragDepth = 0;
function hasFilesInDrag(e: DragEvent) {
  return Array.from(e.dataTransfer?.types ?? []).includes("Files");
}
// While a dialog, the search palette, the tour or the lightbox is up, a drop
// must not change the workspace behind it (a drop on the Open dialog used to
// replace the workspace, and then the link being fetched replaced it again).
// The drag is still accepted with "none" so the browser does not navigate
// away to the dropped file.
const modalOpen = computed(() => !!openMode.value || searchOpen.value || touring.value || !!lightbox.value.src || renaming.value);
function refuseDrop(e: DragEvent): boolean {
  if (!modalOpen.value) return false;
  e.preventDefault();
  if (e.dataTransfer) e.dataTransfer.dropEffect = "none";
  endDrag();
  return true;
}
function onDragEnter(e: DragEvent) {
  if (!hasFilesInDrag(e) || refuseDrop(e)) return;
  e.preventDefault();
  dragDepth++;
  dragging.value = true;
}
function onDragOver(e: DragEvent) {
  if (!hasFilesInDrag(e) || refuseDrop(e)) return;
  e.preventDefault();
  if (hasFiles.value) dropZone.value = e.clientX > window.innerWidth / 2 ? "add" : "replace";
}
function onDragLeave() {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dragging.value = false;
}
// Image slots in the document and the editor handle their own drops and stop
// them from bubbling, so the page's drop handler never hears about them and
// the overlay stayed up. Listening on window in the capture phase sees every
// drop (and a drag cancelled with Esc, "dragend") before anything can stop it.
function endDrag() {
  dragDepth = 0;
  dragging.value = false;
}
async function onDrop(e: DragEvent) {
  if (!hasFilesInDrag(e) || refuseDrop(e)) return;
  e.preventDefault();
  dragDepth = 0;
  dragging.value = false;
  // decide before the await: the drop zone is where the pointer was released
  const replace = !hasFiles.value || dropZone.value === "replace";
  const list = await ws.fromDataTransfer(e.dataTransfer!);
  await ingest(list, replace);
}

// ----------------------------------------------------------- navigation ---
function parseHash(): { path: string; hash: string } | null {
  // per-segment decoding that never throws (a stray "%" used to raise "URI malformed")
  return parseDocHash(location.hash);
}
function onHashChange() {
  const p = parseHash();
  if (!p) return;
  if (!ws.has(p.path)) {
    // a hand-edited or stale link: say so, and put the shown document's address back
    if (!hasFiles.value) return;
    toast("That file is not in this workspace");
    if (ws.current.value) history.replaceState(null, "", docHash(ws.current.value));
    return;
  }
  if (p.path !== ws.current.value) {
    pendingHash.value = p.hash;
    ws.current.value = p.path;
  } else if (p.hash) docView.value?.scrollToHash(p.hash);
}
function navigate(path: string, hash: string) {
  // chosen in the mobile drawer: the drawer (and the focused row) goes away,
  // so focus moves to the document, as after the sample opens. Closed first,
  // so focusDocument's nextTick waits for the drawer to be gone.
  const fromDrawer = treeDrawer.value;
  treeDrawer.value = false;
  if (fromDrawer) focusDocument();
  revealDocument();
  if (path === ws.current.value) {
    if (hash) docView.value?.scrollToHash(hash);
    history.pushState(null, "", docHash(path, hash));
    return;
  }
  pendingHash.value = hash;
  ws.open(path, hash);
}
function openFromTree(path: string) {
  if (isMarkdown(path)) navigate(path, "");
  else if (isImage(path)) lightbox.value = { src: ws.urlFor(path) ?? null, alt: basename(path) };
  else downloadFile(path);
}

watch(ws.current, (c) => {
  if (pendingHash.value === null) pendingHash.value = "";
  // no document any more (last file removed, Close workspace): back to the default title
  if (!c) {
    docTitle.value = "";
    headings.value = [];
  }
});

function onRendered(r: Rendered, rep: LinkReport) {
  headings.value = r.headings;
  words.value = r.words;
  docTitle.value = r.title ?? (ws.current.value ? stem(ws.current.value) : "");
  report.value = rep;
  renderTick.value++;
  if (pendingHash.value !== null) {
    const h = pendingHash.value;
    pendingHash.value = null;
    nextTick(() => {
      if (h) docView.value?.scrollToHash(h);
      else scroller.value?.scrollTo({ top: 0 });
    });
  }
}

function goHeading(id: string) {
  docView.value?.scrollToHash(id);
  if (ws.current.value) history.replaceState(null, "", docHash(ws.current.value, id));
}

function stepDoc(dir: 1 | -1) {
  const list = ws.mdPaths.value;
  const i = list.indexOf(ws.current.value ?? "");
  const next = list[(i + dir + list.length) % list.length];
  if (next) navigate(next, "");
}

// --------------------------------------------------------------- editing ---
let renderTimer: ReturnType<typeof setTimeout> | undefined;
const liveText = ref("");
watch(
  () => [ws.current.value, file.value?.text] as const,
  ([, t]) => {
    if (!editing.value) liveText.value = t ?? "";
  },
  { immediate: true },
);
// Switching files while editing: the preview shows the new file at once, and a
// pending debounced update of the previous file's text must not land on it
let editSeq = 0;
watch(ws.current, () => {
  clearTimeout(renderTimer);
  editSeq++;
  liveText.value = file.value?.text ?? "";
});
function onEdit(text: string) {
  if (!ws.current.value) return;
  ws.updateText(ws.current.value, text);
  clearTimeout(renderTimer);
  const seq = ++editSeq;
  const later = () => {
    // a newer edit or another file since: that one schedules its own render
    if (seq === editSeq) renderTimer = setTimeout(() => (liveText.value = text), 120);
  };
  // An edit the unload backup cannot hold (a multi-MB paste) is being saved at
  // once; rendering a document that size can block the page for most of a
  // second, so it waits until the write is handed to IndexedDB (or 1 s, if
  // another tab holds the storage lock).
  const issued = ws.writeIssued();
  if (issued) Promise.race([issued, new Promise((r) => setTimeout(r, 1000))]).then(later);
  else later();
}
watch(editing, (e) => {
  if (!e) liveText.value = file.value?.text ?? "";
});
function onTopLine(line: number) {
  if (settings.syncScroll) docView.value?.scrollToLine(line);
}

function toggleTask(line: number, checked: boolean, key: string) {
  const path = ws.current.value;
  const src = file.value?.text;
  if (!path || src == null) return;
  // the preview names the source line and a fingerprint of it; while typing the
  // preview lags by the render debounce, so the fingerprint finds the task if lines moved
  const text = toggleTaskLine(src, line, checked, key || undefined);
  if (text == null) {
    clearTimeout(renderTimer);
    liveText.value = src;
    toast("The preview was out of date; try again");
    return;
  }
  ws.updateText(path, text);
  liveText.value = text;
}

async function onEditorImage(f: File, insert: (md: string) => void) {
  const dir = dirname(ws.current.value ?? "");
  const ext = (f.type.split("/")[1] ?? "png").replace("jpeg", "jpg").replace("svg+xml", "svg");
  const base =
    f.name && f.name !== "image.png" ? f.name.replace(/[^\w.\- ]+/g, "_") : `pasted-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.${ext}`;
  let path = join(dir, "images", base);
  for (let i = 2; ws.has(path); i++) path = join(dir, "images", base.replace(/(\.\w+)$/, `-${i}$1`));
  await ws.addImage(path, f);
  const rel = relativeTo(ws.current.value ?? "", path);
  insert(`![${stem(base)}](${rel.includes(" ") ? `<${rel}>` : rel})`);
  toast(`Image saved as ${displayText(rel)}`);
}

async function addImageAt(path: string, f: File) {
  await ws.addImage(path, f);
  toast(`Added ${displayText(basename(path))}`);
}

// ---------------------------------------------------------------- export ---
function downloadFile(path: string) {
  const f = ws.files.value.get(path);
  if (!f) return;
  ws.download(basename(path), f.blob ?? new Blob([f.text ?? ""], { type: "text/markdown;charset=utf-8" }));
}
function downloadCurrent() {
  if (!ws.current.value) return;
  downloadFile(ws.current.value);
  ws.markClean([ws.current.value]);
}
// Edit button and ⌘E. On phones the drawer and the Settings sheet cover the
// editor they would open, so opening it closes them.
function toggleEditing() {
  if (!editing.value) {
    if (drawerSheet.value) treeDrawer.value = false;
    if (settingsSheet.value) panel.value = null;
  }
  editing.value = !editing.value;
}
function reloadPage() {
  // a reload starts from what was saved on this device; edits not downloaded
  // would be gone, so the usual question comes first
  const n = ws.dirtyCount.value;
  if (n && !confirm(`${n} edited file${n === 1 ? " has" : "s have"} not been downloaded. Reload anyway? Your edits will be lost.`)) return;
  window.location.reload();
}
async function downloadZip() {
  const blob = await ws.zipAll();
  // named as the workspace is (renamed "Thesis": Thesis.zip)
  ws.download(`${(ws.workspaceName.value.replace(/\.(md|markdown)$/i, "") || "mdview").replace(/[^\w.\- ]+/g, "_")}.zip`, blob);
  ws.markClean();
}
/**
 * While editing, the preview trails the editor by ~120 ms. Print and export
 * catch up first: the pending update is applied now and the new render
 * awaited, so the last keystrokes are in the output.
 */
function flushPreviewSync(): boolean {
  if (!editing.value) return false;
  clearTimeout(renderTimer);
  const t = file.value?.text ?? "";
  if (liveText.value === t) return false;
  liveText.value = t;
  return true;
}
async function flushPreview() {
  // the preview's render watcher runs in the flush after the text changes
  if (flushPreviewSync()) await nextTick();
  // whether or not a flush was needed, math and diagrams may still be
  // hydrating; wait for that (a newer render takes over), but not forever
  const settled = docView.value?.whenSettled();
  if (settled) await Promise.race([settled, new Promise<void>((done) => setTimeout(done, 5000))]);
}
// the browser's own print (menu, ⌘P elsewhere) gives no time to wait: the
// synchronous part is all that can run before the snapshot
const onBeforePrint = () => flushPreviewSync();

async function exportHtml() {
  await flushPreview();
  const article = docView.value?.root?.parentElement;
  if (!article) return;
  const { buildStandaloneHtml } = await import("~/utils/md/exportHtml");
  const html = await buildStandaloneHtml(article, {
    title: docTitle.value || "Document",
    userCss: css.value,
    dark: false,
    path: ws.current.value ?? undefined,
    remoteImages: settings.remoteImages,
  });
  ws.download(`${stem(ws.current.value ?? "document")}.html`, new Blob([html], { type: "text/html;charset=utf-8" }));
}
async function printDoc() {
  await flushPreview();
  window.print();
}
/**
 * Delete the workspace shown: it is forgotten on this device at once, and an
 * Undo toast can bring it back for UNDO_MS (from memory; useWorkspace retires
 * the undo as soon as anything newer happens). Edits still ask first, as the
 * undo window is short. The tab moves on to the workspace used before it.
 */
const UNDO_MS = 10_000;
let undoTimer: ReturnType<typeof setTimeout> | undefined;
const deletedName = ref("");
/** A workspace action is running: a second one (a double click) does not start */
let wsBusy = false;
async function busy<T>(fn: () => Promise<T>): Promise<T | undefined> {
  if (wsBusy) return undefined;
  wsBusy = true;
  try {
    return await fn();
  } finally {
    wsBusy = false;
  }
}
function deleteWorkspace() {
  return busy(doDelete);
}
async function doDelete() {
  if (!ws.confirmDiscard("Delete the workspace anyway? Your edits will be lost.")) return;
  const name = ws.workspaceName.value;
  editing.value = false;
  // a phone's drawer would otherwise pop back open over the document on Undo
  treeDrawer.value = false;
  if (!(await ws.deleteWorkspace())) {
    if (ws.staleTab.value) toast("Another tab has a newer copy of this workspace: reload this tab first.", 5000, "ws");
    return;
  }
  deletedName.value = name;
  if (!ws.canUndoClose.value) return;
  toasts.value = toasts.value.filter((t) => t.key !== "ws");
  clearTimeout(undoTimer);
  undoTimer = setTimeout(() => ws.dropUndo(), UNDO_MS);
  if (hasFiles.value) focusDocument();
}
function undoClose() {
  return busy(doUndo);
}
async function doUndo() {
  clearTimeout(undoTimer);
  editing.value = false;
  if (await ws.undoClose()) {
    toast("Workspace restored", 3200, "ws");
    // the Undo button is gone with its toast: keyboard users continue in the document
    await nextTick();
    scroller.value?.focus({ preventScroll: true });
  } else toast("This workspace can no longer be restored", 4500, "ws");
}

function switchWorkspace(id: string) {
  return busy(async () => {
    editing.value = false;
    treeDrawer.value = false;
    if (!(await ws.switchTo(id))) return;
    revealDocument();
    focusDocument();
  });
}
function newWorkspace() {
  return busy(async () => {
    editing.value = false;
    treeDrawer.value = false;
    await ws.newWorkspace();
  });
}
const renaming = ref(false);
function saveName(name: string) {
  ws.renameWorkspace(name);
  renaming.value = false;
}
// The header's workspace name, once there is one to show. Not before the page
// is mounted: the prerendered page knows no workspaces, and a list read at
// once (from localStorage) made hydration mismatch.
const mounted = ref(false);
onMounted(() => (mounted.value = true));
const showWsMenu = computed(() => mounted.value && (hasFiles.value || ws.workspaces.value.length > 0));

// -------------------------------------------------------------- keyboard ---
function onKey(e: KeyboardEvent) {
  // While a modal (tour, lightbox, search, Open dialog) is up, app shortcuts
  // would act on the page behind it; only Esc passes, for the modal to handle.
  if (modalOpen.value && e.key !== "Escape") return;
  const mod = e.metaKey || e.ctrlKey;
  const typing = (e.target as HTMLElement).closest?.("input, textarea, select, .cm-editor, [contenteditable]");
  const key = e.key.toLowerCase();
  if (mod && key === "z" && !e.shiftKey && !typing && ws.canUndoClose.value) {
    // the deleted workspace's Undo, from the keyboard (the toast's button is many Tabs away)
    e.preventDefault();
    undoClose();
  } else if (mod && key === "k") {
    e.preventDefault();
    if (hasFiles.value) searchOpen.value = true;
  } else if (mod && key === "o") {
    e.preventDefault();
    pickFiles();
  } else if (mod && key === "e" && file.value) {
    e.preventDefault();
    // closing the editor from inside it removes the focused element: hand
    // focus to the Edit/Preview button instead of letting it fall to <body>
    const fromEditor = editing.value && !!(e.target as HTMLElement).closest?.(".cm-editor");
    toggleEditing();
    if (fromEditor) nextTick(() => editButton.value?.focus());
  } else if (mod && key === "p" && file.value) {
    // print through the app so the preview catches up with the editor first
    e.preventDefault();
    printDoc();
  } else if (mod && key === "s" && file.value) {
    e.preventDefault();
    downloadCurrent();
  } else if (mod && e.key === "\\") {
    e.preventDefault();
    toggleTree();
  } else if (!typing && e.altKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
    e.preventDefault();
    stepDoc(e.key === "ArrowDown" ? 1 : -1);
  } else if (e.key === "Escape" && (e.defaultPrevented || modalOpen.value)) {
    // One Esc closes one layer. A menu stops its own Esc; a dialog, the
    // search palette, the tour or the lightbox handles it itself, so the
    // Settings panel or the drawer underneath stays open.
    return;
  } else if (e.key === "Escape" && treeDrawer.value && drawerEl()?.contains(e.target as Node)) {
    // like Settings: Esc from anywhere in the drawer, its Filter field included
    closeDrawer();
  } else if (e.key === "Escape" && panel.value && settingsBox.value?.contains(e.target as Node)) {
    // Esc leaves Settings from any of its fields too. Blurring first fires the
    // field's change event, so a value typed but not yet committed is kept.
    (e.target as HTMLElement).blur?.();
    closeSettings();
  } else if (e.key === "Escape" && !typing) {
    if (panel.value) closeSettings();
    else if (treeDrawer.value) closeDrawer();
  }
}

// The header button and ⌘\ do the same: on wide screens the file list is a
// column whose visibility is a saved setting; below lg it is a drawer that
// opens over the document and must not change that saved setting.
const wide = ref(true);
let wideQuery: MediaQueryList | null = null;
const onWide = () => {
  wide.value = !!wideQuery?.matches;
  if (wide.value) treeDrawer.value = false;
};
// Below 640 px Settings covers the whole screen, so the drawer would open
// unseen underneath it: there, one sheet at a time
const phone = () => typeof window !== "undefined" && window.matchMedia("(max-width: 639px)").matches;
// While a sheet covers the document on a small screen (the drawer below lg,
// Settings below 640 px), what is behind it is inert: Tab and screen-reader
// swipes stay in the sheet. The header stays usable (its toggles close them).
const isPhone = ref(false);
let phoneQuery: MediaQueryList | null = null;
const onPhone = () => (isPhone.value = !!phoneQuery?.matches);
const drawerSheet = computed(() => treeDrawer.value && !wide.value);
const settingsSheet = computed(() => !!panel.value && isPhone.value);
const drawerEl = () => document.querySelector<HTMLElement>("aside[data-tour=tree]");
// the drawer's contents are gone once it closes: focus goes back to the button that opened it
function closeDrawer() {
  treeDrawer.value = false;
  nextTick(() => treeButton.value?.focus());
}
function toggleTree() {
  if (wide.value) {
    settings.showTree = !settings.showTree;
    return;
  }
  if (treeDrawer.value) {
    // closing from inside it (⌘\ with focus in the list) must not drop focus to <body>
    if (drawerEl()?.contains(document.activeElement)) closeDrawer();
    else treeDrawer.value = false;
    return;
  }
  treeDrawer.value = true;
  if (phone()) panel.value = null;
  // focus moves into the drawer that just opened
  nextTick(() => document.querySelector<HTMLElement>("aside[data-tour=tree] button.row-main, aside[data-tour=tree] input")?.focus());
}
function openSettings() {
  if (phone()) treeDrawer.value = false;
  panel.value = "style";
}

// Settings take focus when they open and give it back to their button when
// they close, so keyboard users are not left on <body>
const settingsBox = ref<HTMLElement | null>(null);
const settingsButton = ref<HTMLElement | null>(null);
function closeSettings() {
  const inside = settingsBox.value?.contains(document.activeElement);
  panel.value = null;
  if (inside || document.activeElement === document.body) nextTick(() => settingsButton.value?.focus());
}
// When a sheet change leaves focus inside something that has just become
// inert (rotating the phone with both sheets open puts the drawer under
// Settings), focus moves into the sheet now on top
watch(
  () => [drawerSheet.value, settingsSheet.value] as const,
  async () => {
    await nextTick();
    const a = document.activeElement;
    if (!(a instanceof HTMLElement) || !a.closest("[inert]")) return;
    if (settingsSheet.value) settingsBox.value?.querySelector<HTMLElement>("[role=tab][aria-selected=true], button")?.focus();
    else if (drawerSheet.value) drawerEl()?.querySelector<HTMLElement>("input, button")?.focus();
    else scroller.value?.focus({ preventScroll: true });
  },
  { flush: "post" },
);
watch(
  () => !!panel.value,
  async (open) => {
    if (!open) return;
    await nextTick();
    settingsBox.value?.querySelector<HTMLElement>("[role=tab][aria-selected=true], button, select, input")?.focus();
  },
);

function onPaste(e: ClipboardEvent) {
  const typing = (e.target as HTMLElement).closest?.("input, textarea, .cm-editor, [contenteditable], dialog");
  if (typing) return;
  const imgs = Array.from(e.clipboardData?.files ?? []).filter((f) => f.type.startsWith("image/"));
  const missing = report.value?.missingImages ?? [];
  if (imgs.length && missing.length) {
    e.preventDefault();
    addImageAt(missing[0]!, imgs[0]!);
    return;
  }
  const text = e.clipboardData?.getData("text/plain");
  if (text && text.trim() && (!hasFiles.value || text.includes("\n"))) {
    e.preventDefault();
    if (/^https?:\/\/\S+$/.test(text.trim())) openUrl(text.trim());
    else openPasted(text, "Pasted.md");
  }
}

onMounted(async () => {
  await ws.restore();
  const p = parseHash();
  if (p && ws.has(p.path)) {
    pendingHash.value = p.hash;
    ws.current.value = p.path;
  } else if (ws.current.value) {
    // a shared or old link to a file this workspace does not have: say so
    // instead of silently showing another document
    if (p?.path) toast("That file is not in this workspace");
    history.replaceState(null, "", docHash(ws.current.value));
  }
  // ?url=… opens a link directly, so a document can be shared as an mdview link
  const params = new URLSearchParams(location.search);
  if (params.get("tour")) {
    history.replaceState(null, "", location.pathname + location.hash);
    startTour();
  }
  const q = params.get("url");
  if (q) {
    history.replaceState(null, "", location.pathname + location.hash);
    openUrl(q);
  }
  window.addEventListener("hashchange", onHashChange);
  window.addEventListener("popstate", onHashChange);
  window.addEventListener("keydown", onKey);
  window.addEventListener("paste", onPaste);
  phoneQuery = window.matchMedia("(max-width: 639px)");
  phoneQuery.addEventListener("change", onPhone);
  onPhone();
  wideQuery = window.matchMedia("(min-width: 1024px)");
  wideQuery.addEventListener("change", onWide);
  onWide();
  window.addEventListener("beforeprint", onBeforePrint);
  window.addEventListener("drop", endDrag, true);
  window.addEventListener("dragend", endDrag, true);
});
onBeforeUnmount(() => {
  window.removeEventListener("hashchange", onHashChange);
  window.removeEventListener("popstate", onHashChange);
  window.removeEventListener("keydown", onKey);
  window.removeEventListener("paste", onPaste);
  wideQuery?.removeEventListener("change", onWide);
  phoneQuery?.removeEventListener("change", onPhone);
  window.removeEventListener("beforeprint", onBeforePrint);
  window.removeEventListener("drop", endDrag, true);
  window.removeEventListener("dragend", endDrag, true);
  cancelOpenUrl();
});

const missingCount = computed(() => report.value?.missingImages.length ?? 0);
const noteText = (p: string) => ws.files.value.get(p)?.text;
const textOf = (p: string) => ws.files.value.get(p)?.text ?? "";

function highlightFirst(query: string) {
  const root = docView.value?.root;
  if (!root || !query) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const i = n.textContent!.toLowerCase().indexOf(query.toLowerCase());
    if (i < 0) continue;
    const range = document.createRange();
    range.setStart(n, i);
    range.setEnd(n, i + query.length);
    const sel = getSelection();
    sel?.removeAllRanges();
    sel?.addRange(range);
    n.parentElement?.scrollIntoView({ block: "center" });
    return;
  }
}

function onSearchPick(path: string, line: number | null, query: string) {
  if (line === null) {
    navigate(path, "");
    return;
  }
  const go = () => {
    docView.value?.scrollToLine(line);
    highlightFirst(query);
  };
  if (path === ws.current.value) {
    go();
    return;
  }
  const wait = renderTick.value;
  const stop = watch(renderTick, (t) => {
    if (t === wait) return;
    stop();
    nextTick(go);
  });
  navigate(path, "");
}
</script>

<template>
  <div class="flex h-dvh flex-col" @dragenter="onDragEnter" @dragover="onDragOver" @dragleave="onDragLeave" @drop="onDrop">
    <input
      ref="fileInput"
      type="file"
      multiple
      class="hidden"
      accept=".md,.markdown,.mdown,.mkd,.mkdn,.mdx,.qmd,.rmd,.txt,.zip,image/*,.svg,.svgz"
      @change="onFileInput"
    />
    <input ref="folderInput" type="file" class="hidden" webkitdirectory multiple @change="onFileInput" />

    <!-- Header -->
    <header class="no-print border-line bg-bg relative z-30 flex h-[52px] flex-none items-center gap-1 border-b px-2 sm:px-3">
      <button
        v-if="hasFiles"
        type="button"
        class="btn btn-icon"
        ref="treeButton"
        :aria-pressed="wide ? settings.showTree : treeDrawer"
        aria-label="Toggle file list (⌘\)"
        title="File list (⌘\)"
        @click="toggleTree"
      >
        <Icon name="sidebar" />
      </button>
      <a href="/" class="mono mr-1 px-1.5 text-[14px] font-medium" @click.prevent="scroller?.scrollTo({ top: 0 })">mdview</a>

      <nav v-if="showWsMenu || crumbs.length" class="text-muted hidden min-w-0 items-center gap-1 text-[13px] md:flex" aria-label="Workspace and current file">
        <span aria-hidden="true">/</span>
        <ClientOnly>
          <WorkspaceMenu
            v-if="showWsMenu"
            class="max-w-[min(18rem,32vw)] min-w-0 shrink"
            data-tour="workspace"
            @switch="switchWorkspace"
            @new="newWorkspace"
            @rename="renaming = true"
            @delete="deleteWorkspace"
          />
        </ClientOnly>
        <span v-if="showWsMenu && crumbs.length" aria-hidden="true">/</span>
        <template v-for="(c, i) in crumbs" :key="i">
          <span :class="i === crumbs.length - 1 ? 'text-ink truncate font-medium' : 'truncate'">{{ c }}</span>
          <span v-if="i < crumbs.length - 1" aria-hidden="true">/</span>
        </template>
        <span v-if="file?.dirty" class="ml-1 rounded-full px-1.5 text-[11px]" style="background: var(--chip-on)" title="Edited in mdview, not downloaded yet"
          >edited</span
        >
      </nav>

      <div class="ml-auto flex items-center gap-0.5">
        <UiMenu label="Open" data-tour="open">
          <template #trigger><Icon name="plus" /><span class="hidden sm:inline">Open</span></template>
          <button class="menu-item" role="menuitem" @click="pickFiles"><Icon name="file" />Files or zip<span class="hint">⌘O</span></button>
          <button class="menu-item" role="menuitem" @click="pickFolder"><Icon name="folder" />Folder</button>
          <button
            class="menu-item"
            role="menuitem"
            @click="
              openMode = 'url';
              remote.error = '';
            "
          >
            <Icon name="link" />Link or GitHub repo
          </button>
          <button class="menu-item" role="menuitem" @click="openMode = 'paste'"><Icon name="paste" />Paste text</button>
          <div class="menu-sep" />
          <button class="menu-item" role="menuitem" @click="openSample(false)"><Icon name="sparkles" />Sample workspace</button>
          <template v-if="hasFiles">
            <div class="menu-sep" />
            <button class="menu-item" role="menuitem" @click="deleteWorkspace"><Icon name="trash" />Delete workspace</button>
          </template>
        </UiMenu>

        <template v-if="hasFiles">
          <button type="button" class="btn" data-tour="search" aria-label="Search (⌘K)" title="Search (⌘K)" @click="searchOpen = true">
            <Icon name="search" /><span class="kbd hidden lg:inline">⌘K</span>
          </button>
          <button v-if="file" ref="editButton" type="button" class="btn" data-tour="edit" :aria-pressed="editing" title="Edit (⌘E)" @click="toggleEditing">
            <Icon :name="editing ? 'eye' : 'edit'" /><span class="hidden sm:inline">{{ editing ? "Preview" : "Edit" }}</span>
          </button>
          <UiMenu v-if="file" label="Export" align="right" data-tour="export">
            <template #trigger><Icon name="download" /><span class="hidden sm:inline">Export</span></template>
            <div class="menu-label">This document</div>
            <button class="menu-item" role="menuitem" @click="printDoc"><Icon name="printer" />Print or save as PDF<span class="hint">⌘P</span></button>
            <button class="menu-item" role="menuitem" @click="exportHtml"><Icon name="html" />Standalone HTML</button>
            <button class="menu-item" role="menuitem" @click="downloadCurrent"><Icon name="md" />Markdown file<span class="hint">⌘S</span></button>
            <div class="menu-sep" />
            <div class="menu-label">Workspace</div>
            <button class="menu-item" role="menuitem" @click="downloadZip">
              <Icon name="zip" />All files as zip<span v-if="ws.dirtyCount.value" class="hint">{{ ws.dirtyCount.value }} edited</span>
            </button>
          </UiMenu>
        </template>

        <button
          ref="settingsButton"
          type="button"
          class="btn btn-icon"
          data-tour="style"
          :aria-pressed="!!panel"
          aria-label="Style and settings"
          title="Style and settings"
          @click="panel ? closeSettings() : openSettings()"
        >
          <Icon name="style" />
        </button>
        <UiMenu label="Help" align="right" data-tour="help">
          <template #trigger><Icon name="help" /></template>
          <button class="menu-item" role="menuitem" @click="startTour"><Icon name="sparkles" />Quick tour</button>
          <a class="menu-item" role="menuitem" href="/guide"><Icon name="book" />Guide and syntax reference</a>
          <a class="menu-item" role="menuitem" href="/guide#shortcuts"><Icon name="code" />Keyboard shortcuts</a>
          <div class="menu-sep" />
          <a class="menu-item" role="menuitem" href="https://github.com/martin-sivak/mdview" target="_blank" rel="noopener"
            ><Icon name="github" />Source code</a
          >
        </UiMenu>
        <button
          type="button"
          class="btn btn-icon"
          :aria-label="dark ? 'Light theme' : 'Dark theme'"
          :title="dark ? 'Light theme' : 'Dark theme'"
          @click="colorMode.preference = dark ? 'light' : 'dark'"
        >
          <Icon :name="dark ? 'sun' : 'moon'" />
        </button>
        <button
          v-if="file && !editing"
          type="button"
          class="btn btn-icon hidden xl:inline-flex"
          :aria-pressed="settings.showOutline"
          aria-label="Toggle table of contents"
          title="Table of contents"
          @click="settings.showOutline = !settings.showOutline"
        >
          <Icon name="outline" />
        </button>
      </div>
    </header>

    <!-- Body -->
    <div class="relative flex min-h-0 flex-1">
      <template v-if="hasFiles">
        <!-- file list: a column on large screens, a drawer below -->
        <aside
          v-if="settings.showTree || treeDrawer"
          data-tour="tree"
          aria-label="Files"
          :inert="settingsSheet || undefined"
          class="no-print pane border-line z-20 w-[264px] flex-none border-r"
          :class="treeDrawer ? 'max-lg:absolute max-lg:inset-y-0 max-lg:left-0 max-lg:shadow-xl' : 'max-lg:hidden'"
        >
          <div class="flex h-full flex-col">
            <!-- the workspace's own menu, on its name (an x here read as "close this drawer" on phones) -->
            <div v-if="hasFiles" class="border-line border-b px-2 py-1">
              <WorkspaceMenu block @switch="switchWorkspace" @new="newWorkspace" @rename="renaming = true" @delete="deleteWorkspace" />
            </div>
            <FileTree
              class="min-h-0 flex-1"
              :paths="ws.paths.value"
              :current="ws.current.value"
              :dirty="dirtySet"
              @open="openFromTree"
              @remove="ws.removeFile"
            />
          </div>
        </aside>
        <div v-if="treeDrawer" class="no-print fixed inset-0 z-10 bg-black/20 lg:hidden" @click="treeDrawer = false" />

        <main class="flex min-w-0 flex-1" :inert="drawerSheet || settingsSheet || undefined">
          <div v-if="editing && file" class="no-print border-line min-w-0 flex-1 border-r" :class="settings.editLayout === 'editor' ? '' : 'md:max-w-[50%]'">
            <ClientOnly>
              <EditorPane :path="file.path" :text="file.text ?? ''" :dark="dark" @change="onEdit" @top-line="onTopLine" @image="onEditorImage" />
            </ClientOnly>
          </div>
          <div
            v-show="!(editing && settings.editLayout === 'editor')"
            ref="scroller"
            data-scroller
            tabindex="-1"
            data-tour="doc"
            class="print-root scroll-thin min-w-0 flex-1 overflow-y-auto"
            :class="{ 'max-md:hidden': editing }"
          >
            <div v-if="file" class="px-5 pt-10 pb-32 sm:px-10 lg:px-14">
              <p v-if="missingCount && !editing" class="no-print text-muted mx-auto mb-6 max-w-[46rem] text-[12.5px]">
                {{ missingCount }} image{{ missingCount === 1 ? " is" : "s are" }} referenced but not in the workspace. Drop each on its slot, or drop the image
                files anywhere to add them.
              </p>
              <DocView
                ref="docView"
                :path="file.path"
                :text="editing ? liveText : (file.text ?? '')"
                :features="features"
                :dark="dark"
                :remote-images="settings.remoteImages"
                :base-url="ws.baseUrl.value || undefined"
                :paths="ws.paths.value"
                :has="ws.has"
                :url-for="ws.urlFor"
                :note-text="noteText"
                :version="version"
                @navigate="navigate"
                @broken-link="(m: string) => toast(displayText(m, 120))"
                @download="downloadFile"
                @image="(src: string, alt: string) => (lightbox = { src, alt })"
                @add-image="addImageAt"
                @open-url="openUrl"
                @toggle-task="toggleTask"
                @rendered="onRendered"
              />
            </div>
            <div v-else class="text-muted grid h-full place-items-center p-10 text-center text-[14px]">
              <div>
                <p>No Markdown document in this workspace.</p>
                <p class="mt-1">Images and other files are listed on the left.</p>
              </div>
            </div>
          </div>
        </main>

        <aside
          v-if="file && settings.showOutline && !editing && !panel"
          data-tour="outline"
          aria-label="On this page"
          class="no-print pane border-line hidden w-[248px] flex-none border-l xl:block"
        >
          <OutlinePanel :headings="headings" :scroller="scroller" :words="words" :version="renderTick" @go="goHeading" />
        </aside>
      </template>

      <main v-else class="scroll-thin min-w-0 flex-1 overflow-y-auto">
        <EmptyState
          @files="pickFiles"
          @folder="pickFolder"
          @url="
            openMode = 'url';
            remote.error = '';
          "
          @paste="openMode = 'paste'"
          @sample="openSample(false)"
          @tour="startTour"
          @switch="switchWorkspace"
        />
      </main>

      <div v-if="panel" ref="settingsBox" class="no-print z-20 w-[360px] flex-none max-sm:absolute max-sm:inset-0 max-sm:w-auto">
        <SettingsPanel :tab="panel" @close="closeSettings" @tab="(t: 'style' | 'syntax' | 'view') => (panel = t)" @toast="toast" />
      </div>
    </div>

    <!-- Drop overlay -->
    <div
      v-if="dragging"
      class="no-print pointer-events-none fixed inset-0 z-50 flex gap-3 bg-[color-mix(in_srgb,var(--bg)_82%,transparent)] p-3 backdrop-blur-[2px]"
    >
      <div class="drop-target" :class="{ on: !hasFiles || dropZone === 'replace' }">
        <Icon name="upload" :size="28" />
        <p class="mt-3 text-[17px] font-medium">
          {{ hasFiles && !ws.storageBlocked.value ? "Open as a new workspace" : hasFiles ? "Open instead" : "Drop to open" }}
        </p>
        <p class="text-muted mt-1 text-[13.5px]">Markdown files, folders, zips, images</p>
      </div>
      <div v-if="hasFiles" class="drop-target" :class="{ on: dropZone === 'add' }">
        <Icon name="plus" :size="28" />
        <p class="mt-3 text-[17px] font-medium">Add to this workspace</p>
        <p class="text-muted mt-1 text-[13.5px]">Images fill the slots that expect them</p>
      </div>
    </div>

    <div v-if="ws.status.busy" class="no-print toast fixed bottom-5 left-1/2 z-50 -translate-x-1/2" role="status">Reading files…</div>
    <div class="no-print fixed right-4 bottom-4 z-50 flex flex-col items-end gap-2" aria-live="polite">
      <div v-for="t in toasts" :key="t.id" class="toast">{{ t.text }}</div>
      <div v-if="ws.canUndoClose.value" class="toast">
        {{ deletedName ? `“${displayText(deletedName, 40)}” deleted` : "Workspace deleted" }} and forgotten on this device
        <button type="button" class="ul ml-2 font-medium" aria-keyshortcuts="Meta+Z Control+Z" @click="undoClose">Undo</button
        ><span class="text-muted ml-1 text-[12px]">⌘Z</span>
      </div>
      <div v-if="ws.listUnsaved.value && !ws.storageBlocked.value && dismissedStorage !== 'list'" class="toast" role="alert">
        Browser storage is full, so the list of workspaces could not be saved. Delete a workspace you no longer need to make room.
        <button type="button" class="ul ml-2" @click="dismissedStorage = 'list'">Dismiss</button>
      </div>
      <div v-if="ws.storageError.value && ws.storageError.value !== dismissedStorage" class="toast">
        {{ ws.storageError.value }}
        <button type="button" class="ul ml-2" @click="dismissedStorage = ws.storageError.value">Dismiss</button>
      </div>
      <!-- another tab saved newer work: this tab stops saving until it reloads -->
      <div v-if="ws.staleTab.value" class="toast" role="alert">
        This workspace was changed or deleted in another tab, so this tab no longer saves.
        <template v-if="ws.dirtyCount.value">Download your edits first, then reload.</template>
        <template v-else>Reload to see the latest.</template>
        <span class="mt-1.5 flex gap-3">
          <button v-if="ws.dirtyCount.value" type="button" class="ul" @click="downloadZip">All files as zip</button>
          <button type="button" class="ul" @click="reloadPage">Reload</button>
        </span>
      </div>
    </div>

    <SearchPalette :open="searchOpen" :paths="ws.mdPaths.value" :text-of="textOf" @close="searchOpen = false" @pick="onSearchPick" />
    <RenameDialog
      :open="renaming"
      :name="ws.entry.value?.auto === false ? ws.workspaceName.value : ''"
      :auto="ws.entry.value?.auto !== false"
      @close="renaming = false"
      @save="saveName"
    />
    <OpenDialog
      :mode="openMode"
      :busy="remote.busy"
      :progress="remote.progress"
      :error="remote.error"
      @close="closeOpenDialog"
      @url="(u: string) => openUrl(u, 'dialog')"
      @paste="openPasted"
    />
    <QuickTour :open="touring" @close="touring = false" />
    <ImageLightbox :src="lightbox.src" :alt="lightbox.alt" @close="lightbox = { src: null, alt: '' }" />
  </div>
</template>

<style scoped>
.drop-target {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  border: 2px dashed var(--line);
  border-radius: 18px;
  color: var(--muted);
  transition:
    border-color 0.12s,
    background 0.12s,
    color 0.12s;
}
.drop-target.on {
  border-color: var(--accent);
  color: var(--ink);
  background: color-mix(in srgb, var(--accent) 7%, transparent);
}
</style>
