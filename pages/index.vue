<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { basename, dirname, isImage, isMarkdown, join, relativeTo, stem } from "~/utils/md/paths";
import { loadRemote } from "~/utils/md/remote";
import { sampleFiles } from "~/utils/md/sample";
import type { Rendered } from "~/utils/md/render";
import type { LinkReport } from "~/utils/md/links";
import type { Heading } from "~/utils/md/plugins";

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
const toasts = ref<{ id: number; text: string }[]>([]);
const headings = ref<Heading[]>([]);
const words = ref(0);
const docTitle = ref("");
const report = ref<LinkReport | null>(null);
const version = ref(0);
const renderTick = ref(0);
const pendingHash = ref<string | null>(null);
const touring = ref(false);

const docView = ref<{ root: HTMLElement | null; scrollToHash: (h: string) => void; scrollToLine: (l: number) => void } | null>(null);
const scroller = ref<HTMLElement | null>(null);
const fileInput = ref<HTMLInputElement | null>(null);
const folderInput = ref<HTMLInputElement | null>(null);

const hasFiles = computed(() => ws.files.value.size > 0);
const file = ws.currentFile;
const dirtySet = computed(() => new Set([...ws.files.value.values()].filter((f) => f.dirty).map((f) => f.path)));
const crumbs = computed(() => (ws.current.value ? ws.current.value.split("/") : []));

watch(ws.files, () => version.value++);

useHead({
  title: () => (docTitle.value ? `${docTitle.value} · mdview` : "mdview: Markdown viewer in your browser"),
  style: [{ key: "user-styles", innerHTML: () => css.value }],
});

let toastId = 0;
function toast(text: string, ms = 3200) {
  const id = ++toastId;
  toasts.value.push({ id, text });
  setTimeout(() => (toasts.value = toasts.value.filter((t) => t.id !== id)), ms);
}

// ---------------------------------------------------------------- opening ---
async function ingest(list: File[], replace: boolean) {
  if (list.length === 0) return;
  ws.status.busy = true;
  try {
    const { files, skipped } = await ws.fromFileList(list);
    const docs = files.filter((f) => f.kind === "md");
    if (files.length === 0) {
      toast("No Markdown files or images in what you opened");
      return;
    }
    const first = list[0] as File & { webkitRelativePath?: string };
    const label = list.length === 1 ? first.name.replace(/\.zip$/i, "") : first.webkitRelativePath?.split("/")[0] || `${files.length} files`;
    // images dropped alone are added to the open workspace
    const onlyImages = docs.length === 0;
    await ws.addFiles(files, { replace: replace && !onlyImages, label: replace && !onlyImages ? label : undefined });
    editing.value = false;
    if (onlyImages) toast(`Added ${files.length} image${files.length === 1 ? "" : "s"}`);
    else if (!replace) toast(`Added ${files.length} file${files.length === 1 ? "" : "s"}`);
    if (skipped.length) toast(`Skipped ${skipped.length}: ${skipped.slice(0, 3).join(", ")}${skipped.length > 3 ? "…" : ""}`, 6000);
  } catch (e) {
    toast((e as Error).message || "Could not open that");
  } finally {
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
  await ws.addFiles(sampleFiles(), { replace: true, label: "Sample workspace" });
  editing.value = false;
  panel.value = null;
  if (tour || !localStorage.getItem("mdview.tour.done")) startTour();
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

async function openUrl(url: string) {
  remote.value = { busy: true, progress: "", error: "" };
  if (!openMode.value) openMode.value = "url";
  try {
    const r = await loadRemote(url, fetch, (done, total) => (remote.value.progress = `Fetched ${done} of ${total} files…`));
    await ws.addFiles(r.files, { replace: true, label: r.label, baseUrl: r.baseUrl ?? "", open: r.entry });
    editing.value = false;
    openMode.value = null;
    if (r.skipped.length) toast(`${r.skipped.length} file${r.skipped.length === 1 ? " was" : "s were"} left out (limits or errors)`, 5000);
    remote.value.busy = false;
  } catch (e) {
    remote.value = { busy: false, progress: "", error: (e as Error).message };
  }
}

async function openPasted(text: string, name: string) {
  let path = name;
  for (let i = 2; ws.has(path); i++) path = name.replace(/(\.\w+)$/, ` ${i}$1`);
  await ws.addFiles([{ path, kind: "md", text, size: text.length, dirty: true }], { open: path, label: hasFiles.value ? undefined : "Pasted" });
  openMode.value = null;
}

// ---------------------------------------------------------- drag and drop ---
let dragDepth = 0;
function hasFilesInDrag(e: DragEvent) {
  return Array.from(e.dataTransfer?.types ?? []).includes("Files");
}
function onDragEnter(e: DragEvent) {
  if (!hasFilesInDrag(e)) return;
  e.preventDefault();
  dragDepth++;
  dragging.value = true;
}
function onDragOver(e: DragEvent) {
  if (!hasFilesInDrag(e)) return;
  e.preventDefault();
  if (hasFiles.value) dropZone.value = e.clientX > window.innerWidth / 2 ? "add" : "replace";
}
function onDragLeave() {
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dragging.value = false;
}
async function onDrop(e: DragEvent) {
  if (!hasFilesInDrag(e)) return;
  e.preventDefault();
  dragDepth = 0;
  dragging.value = false;
  const list = await ws.fromDataTransfer(e.dataTransfer!);
  await ingest(list, !hasFiles.value || dropZone.value === "replace");
}

// ----------------------------------------------------------- navigation ---
function parseHash(): { path: string; hash: string } | null {
  const h = location.hash;
  if (!h.startsWith("#/")) return null;
  const rest = h.slice(2);
  const i = rest.indexOf("#");
  const path = decodeURI(i >= 0 ? rest.slice(0, i) : rest);
  const hash = i >= 0 ? decodeURIComponent(rest.slice(i + 1)) : "";
  return { path, hash };
}
function onHashChange() {
  const p = parseHash();
  if (!p || !ws.has(p.path)) return;
  if (p.path !== ws.current.value) {
    pendingHash.value = p.hash;
    ws.current.value = p.path;
  } else if (p.hash) docView.value?.scrollToHash(p.hash);
}
function navigate(path: string, hash: string) {
  treeDrawer.value = false;
  if (path === ws.current.value) {
    if (hash) docView.value?.scrollToHash(hash);
    history.pushState(null, "", `#/${encodeURI(path)}${hash ? "#" + encodeURIComponent(hash) : ""}`);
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

watch(ws.current, () => {
  if (pendingHash.value === null) pendingHash.value = "";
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
  if (ws.current.value) history.replaceState(null, "", `#/${encodeURI(ws.current.value)}#${encodeURIComponent(id)}`);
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
function onEdit(text: string) {
  if (!ws.current.value) return;
  ws.updateText(ws.current.value, text);
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => (liveText.value = text), 120);
}
watch(editing, (e) => {
  if (!e) liveText.value = file.value?.text ?? "";
});
function onTopLine(line: number) {
  if (settings.syncScroll) docView.value?.scrollToLine(line);
}

function toggleTask(index: number, checked: boolean) {
  const path = ws.current.value;
  const src = file.value?.text;
  if (!path || src == null) return;
  const lines = src.split("\n");
  let fence: string | null = null;
  let n = -1;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const fm = /^\s*(`{3,}|~{3,})/.exec(l);
    if (fm) {
      if (!fence) fence = fm[1]!;
      else if (l.trim().startsWith(fence)) fence = null;
      continue;
    }
    if (fence) continue;
    const m = /^(\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\])/.exec(l);
    if (m && ++n === index) {
      lines[i] = m[1] + (checked ? "x" : " ") + m[3] + l.slice(m[0].length);
      const text = lines.join("\n");
      ws.updateText(path, text);
      liveText.value = text;
      return;
    }
  }
}

async function onEditorImage(f: File, insert: (md: string) => void) {
  const dir = dirname(ws.current.value ?? "");
  const ext = (f.type.split("/")[1] ?? "png").replace("jpeg", "jpg").replace("svg+xml", "svg");
  const base = f.name && f.name !== "image.png" ? f.name.replace(/[^\w.\- ]+/g, "_") : `pasted-${new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19)}.${ext}`;
  let path = join(dir, "images", base);
  for (let i = 2; ws.has(path); i++) path = join(dir, "images", base.replace(/(\.\w+)$/, `-${i}$1`));
  await ws.addImage(path, f);
  const rel = relativeTo(ws.current.value ?? "", path);
  insert(`![${stem(base)}](${rel.includes(" ") ? `<${rel}>` : rel})`);
  toast(`Image saved as ${rel}`);
}

async function addImageAt(path: string, f: File) {
  await ws.addImage(path, f);
  toast(`Added ${basename(path)}`);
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
async function downloadZip() {
  const blob = await ws.zipAll();
  ws.download(`${(ws.label.value || "mdview").replace(/[^\w.\- ]+/g, "_")}.zip`, blob);
  ws.markClean();
}
async function exportHtml() {
  const article = docView.value?.root?.parentElement;
  if (!article) return;
  const { buildStandaloneHtml } = await import("~/utils/md/exportHtml");
  const html = await buildStandaloneHtml(article, { title: docTitle.value || "Document", userCss: css.value, dark: false });
  ws.download(`${stem(ws.current.value ?? "document")}.html`, new Blob([html], { type: "text/html;charset=utf-8" }));
}
function printDoc() {
  window.print();
}
async function closeAll() {
  if (ws.dirtyCount.value && !confirm(`${ws.dirtyCount.value} edited file${ws.dirtyCount.value === 1 ? " has" : "s have"} not been downloaded. Close everything anyway?`)) return;
  editing.value = false;
  await ws.closeAll();
  toast("Workspace closed and forgotten on this device");
}

// -------------------------------------------------------------- keyboard ---
function onKey(e: KeyboardEvent) {
  const mod = e.metaKey || e.ctrlKey;
  const typing = (e.target as HTMLElement).closest?.("input, textarea, select, .cm-editor, [contenteditable]");
  const key = e.key.toLowerCase();
  if (mod && key === "k") {
    e.preventDefault();
    if (hasFiles.value) searchOpen.value = true;
  } else if (mod && key === "o") {
    e.preventDefault();
    pickFiles();
  } else if (mod && key === "e" && file.value) {
    e.preventDefault();
    editing.value = !editing.value;
  } else if (mod && key === "s" && file.value) {
    e.preventDefault();
    downloadCurrent();
  } else if (mod && e.key === "\\") {
    e.preventDefault();
    settings.showTree = !settings.showTree;
  } else if (!typing && e.altKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
    e.preventDefault();
    stepDoc(e.key === "ArrowDown" ? 1 : -1);
  } else if (e.key === "Escape" && !typing) {
    if (panel.value) panel.value = null;
    else if (treeDrawer.value) treeDrawer.value = false;
  }
}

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
    history.replaceState(null, "", `#/${encodeURI(ws.current.value)}`);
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
});
onBeforeUnmount(() => {
  window.removeEventListener("hashchange", onHashChange);
  window.removeEventListener("popstate", onHashChange);
  window.removeEventListener("keydown", onKey);
  window.removeEventListener("paste", onPaste);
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
    <input ref="fileInput" type="file" multiple class="hidden" accept=".md,.markdown,.mdown,.mkd,.mkdn,.mdx,.qmd,.rmd,.txt,.zip,image/*" @change="onFileInput" />
    <input ref="folderInput" type="file" class="hidden" webkitdirectory multiple @change="onFileInput" />

    <!-- Header -->
    <header class="no-print border-line bg-bg relative z-30 flex h-[52px] flex-none items-center gap-1 border-b px-2 sm:px-3">
      <button
        v-if="hasFiles"
        type="button"
        class="btn btn-icon"
        :aria-pressed="settings.showTree"
        aria-label="Toggle file list (⌘\)"
        title="File list (⌘\)"
        @click="
          treeDrawer = !treeDrawer;
          settings.showTree = !settings.showTree;
        "
      >
        <Icon name="sidebar" />
      </button>
      <a href="/" class="mono mr-1 px-1.5 text-[14px] font-medium" @click.prevent="scroller?.scrollTo({ top: 0 })">mdview</a>

      <nav v-if="crumbs.length" class="text-muted hidden min-w-0 items-center gap-1 text-[13px] md:flex" aria-label="Current file">
        <span aria-hidden="true">/</span>
        <template v-for="(c, i) in crumbs" :key="i">
          <span :class="i === crumbs.length - 1 ? 'text-ink truncate font-medium' : 'truncate'">{{ c }}</span>
          <span v-if="i < crumbs.length - 1" aria-hidden="true">/</span>
        </template>
        <span v-if="file?.dirty" class="ml-1 rounded-full px-1.5 text-[11px]" style="background: var(--chip-on)" title="Edited in mdview, not downloaded yet">edited</span>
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
            <button class="menu-item" role="menuitem" @click="closeAll"><Icon name="trash" />Close all and forget</button>
          </template>
        </UiMenu>

        <template v-if="hasFiles">
          <button type="button" class="btn" data-tour="search" aria-label="Search (⌘K)" title="Search (⌘K)" @click="searchOpen = true">
            <Icon name="search" /><span class="kbd hidden lg:inline">⌘K</span>
          </button>
          <button v-if="file" type="button" class="btn" data-tour="edit" :aria-pressed="editing" title="Edit (⌘E)" @click="editing = !editing">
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

        <button type="button" class="btn btn-icon" data-tour="style" :aria-pressed="!!panel" aria-label="Style and settings" title="Style and settings" @click="panel = panel ? null : 'style'">
          <Icon name="style" />
        </button>
        <UiMenu label="Help" align="right" data-tour="help">
          <template #trigger><Icon name="help" /></template>
          <button class="menu-item" role="menuitem" @click="startTour"><Icon name="sparkles" />Quick tour</button>
          <a class="menu-item" role="menuitem" href="/guide"><Icon name="book" />Guide and syntax reference</a>
          <a class="menu-item" role="menuitem" href="/guide#shortcuts"><Icon name="code" />Keyboard shortcuts</a>
          <div class="menu-sep" />
          <a class="menu-item" role="menuitem" href="https://github.com/martin-sivak/mdview" target="_blank" rel="noopener"><Icon name="github" />Source code</a>
        </UiMenu>
        <button type="button" class="btn btn-icon" :aria-label="dark ? 'Light theme' : 'Dark theme'" :title="dark ? 'Light theme' : 'Dark theme'" @click="colorMode.preference = dark ? 'light' : 'dark'">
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
          class="no-print pane border-line z-20 w-[264px] flex-none border-r"
          :class="treeDrawer ? 'max-lg:absolute max-lg:inset-y-0 max-lg:left-0 max-lg:shadow-xl' : 'max-lg:hidden'"
        >
          <div class="flex h-full flex-col">
            <div v-if="ws.label.value" class="text-muted border-line truncate border-b px-4 py-2.5 text-[12.5px]" :title="ws.label.value">{{ ws.label.value }}</div>
            <FileTree class="min-h-0 flex-1" :paths="ws.paths.value" :current="ws.current.value" :dirty="dirtySet" @open="openFromTree" @remove="ws.removeFile" />
          </div>
        </aside>
        <div v-if="treeDrawer" class="no-print fixed inset-0 z-10 bg-black/20 lg:hidden" @click="treeDrawer = false" />

        <main class="flex min-w-0 flex-1">
          <div v-if="editing && file" class="no-print border-line min-w-0 flex-1 border-r" :class="settings.editLayout === 'editor' ? '' : 'md:max-w-[50%]'">
            <ClientOnly>
              <EditorPane :path="file.path" :text="file.text ?? ''" :dark="dark" @change="onEdit" @top-line="onTopLine" @image="onEditorImage" />
            </ClientOnly>
          </div>
          <div
            v-show="!(editing && settings.editLayout === 'editor')"
            ref="scroller"
            data-scroller
            data-tour="doc"
            class="print-root scroll-thin min-w-0 flex-1 overflow-y-auto"
            :class="{ 'max-md:hidden': editing }"
          >
            <div v-if="file" class="px-5 pt-10 pb-32 sm:px-10 lg:px-14">
              <p v-if="missingCount && !editing" class="no-print text-muted mx-auto mb-6 max-w-[46rem] text-[12.5px]">
                {{ missingCount }} image{{ missingCount === 1 ? " is" : "s are" }} referenced but not in the workspace. Drop each on its slot, or drop the image files anywhere to add them.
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

        <aside v-if="file && settings.showOutline && !editing && !panel" data-tour="outline" class="no-print pane border-line hidden w-[248px] flex-none border-l xl:block">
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
        />
      </main>

      <div v-if="panel" class="no-print z-20 w-[360px] flex-none max-sm:absolute max-sm:inset-0 max-sm:w-auto">
        <SettingsPanel :tab="panel" @close="panel = null" @tab="(t: 'style' | 'syntax' | 'view') => (panel = t)" @toast="toast" />
      </div>
    </div>

    <!-- Drop overlay -->
    <div v-if="dragging" class="no-print pointer-events-none fixed inset-0 z-50 flex gap-3 bg-[color-mix(in_srgb,var(--bg)_82%,transparent)] p-3 backdrop-blur-[2px]">
      <div class="drop-target" :class="{ on: !hasFiles || dropZone === 'replace' }">
        <Icon name="upload" :size="28" />
        <p class="mt-3 text-[17px] font-medium">{{ hasFiles ? "Open instead" : "Drop to open" }}</p>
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
      <div v-if="ws.storageError.value" class="toast">{{ ws.storageError.value }}</div>
    </div>

    <SearchPalette :open="searchOpen" :paths="ws.mdPaths.value" :text-of="textOf" @close="searchOpen = false" @pick="onSearchPick" />
    <OpenDialog :mode="openMode" :busy="remote.busy" :progress="remote.progress" :error="remote.error" @close="openMode = null" @url="openUrl" @paste="openPasted" />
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
