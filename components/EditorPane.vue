<script setup lang="ts">
// Markdown source editor (CodeMirror 6, loaded when editing starts).
// Pasting or dropping an image stores it in the workspace and inserts a link.
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import type { EditorView } from "@codemirror/view";
import { eolSupport, toEditorText } from "../utils/md/eol";

const props = defineProps<{ path: string; text: string; dark: boolean }>();
const emit = defineEmits<{ change: [text: string]; topLine: [line: number]; image: [file: File, insert: (md: string) => void] }>();

const host = ref<HTMLElement | null>(null);
const view = shallowRef<EditorView | null>(null);
const loading = ref(true);
let themeCompartment: import("@codemirror/state").Compartment | null = null;
let themes: { light: import("@codemirror/state").Extension; dark: import("@codemirror/state").Extension } | null = null;
// Kept from onMounted so a file switch can build a fresh state (own undo
// history) with the same extensions
let makeState: ((doc: string) => import("@codemirror/state").EditorState) | null = null;
let addToHistory: (typeof import("@codemirror/state").Transaction)["addToHistory"] | null = null;
// Each state's line ending, fixed when it is made from the file's text (see utils/md/eol)
let eol: ReturnType<typeof eolSupport> | null = null;
/** A state's text with the file's own line endings */
const textOf = (state: import("@codemirror/state").EditorState) => (eol ? eol.textOf(state) : state.doc.toString());
// Each file's editor state (text, undo history, cursor) and scroll position,
// so switching back to a file keeps its undo history and lands where you were
const saved = new Map<string, { state: import("@codemirror/state").EditorState; top: number }>();
let shownPath = "";
// The text this editor last reported: when it comes back as the prop, the
// watcher below can skip turning the whole document into a string again
let lastEmitted: string | null = null;
/**
 * Past this size the editor drops Markdown highlighting. Lezer re-parses a
 * whole paragraph on every keystroke, and a 2.5 MB file without blank lines is
 * one paragraph: typing cost over half a second per key.
 */
const HIGHLIGHT_LIMIT = 1_000_000;

onMounted(async () => {
  const [
    { EditorView, keymap, lineNumbers, highlightActiveLine, drawSelection },
    { EditorState, Compartment, Transaction, Facet },
    { markdown, markdownLanguage },
    { languages },
    cmds,
    lang,
    search,
    { oneDark },
  ] = await Promise.all([
    import("@codemirror/view"),
    import("@codemirror/state"),
    import("@codemirror/lang-markdown"),
    import("@codemirror/language-data"),
    import("@codemirror/commands"),
    import("@codemirror/language"),
    import("@codemirror/search"),
    import("@codemirror/theme-one-dark"),
  ]);
  themeCompartment = new Compartment();
  const base = EditorView.theme({
    "&": { height: "100%", fontSize: "13.5px", backgroundColor: "transparent" },
    ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.65" },
    ".cm-content": { padding: "20px 0 40vh", maxWidth: "52rem" },
    ".cm-gutters": { backgroundColor: "transparent", border: "none", color: "var(--muted)", opacity: "0.6" },
    ".cm-activeLine": { backgroundColor: "var(--chip)" },
    ".cm-activeLineGutter": { backgroundColor: "transparent" },
    "&.cm-focused": { outline: "none" },
  });
  themes = { light: [lang.syntaxHighlighting(lang.defaultHighlightStyle)], dark: oneDark };
  addToHistory = Transaction.addToHistory;
  eol = eolSupport({ Facet });
  const extensions = [
    lineNumbers(),
    highlightActiveLine(),
    drawSelection(),
    cmds.history(),
    lang.indentOnInput(),
    search.highlightSelectionMatches(),
    keymap.of([...cmds.defaultKeymap, ...cmds.historyKeymap, ...search.searchKeymap, cmds.indentWithTab]),
    EditorView.lineWrapping,
    base,
    EditorView.updateListener.of((u) => {
      if (!u.docChanged) return;
      lastEmitted = textOf(u.state);
      emit("change", lastEmitted);
    }),
    EditorView.domEventHandlers({
      scroll: (_e, v) => {
        const block = v.lineBlockAtHeight(v.scrollDOM.scrollTop);
        emit("topLine", v.state.doc.lineAt(block.from).number - 1);
      },
      paste: (e, v) => handleFiles(e.clipboardData?.files, v, e),
      drop: (e, v) => handleFiles(e.dataTransfer?.files, v, e),
    }),
  ];
  // the theme is read when a state is made, so a file opened after a theme
  // change gets the current one
  const md = markdown({ base: markdownLanguage, codeLanguages: languages });
  makeState = (doc) =>
    EditorState.create({
      doc,
      extensions: [extensions, doc.length <= HIGHLIGHT_LIMIT ? md : [], themeCompartment!.of(props.dark ? themes!.dark : themes!.light), eol!.of(doc)],
    });
  shownPath = props.path;
  view.value = new EditorView({ state: makeState(props.text), parent: host.value! });
  loading.value = false;
  view.value.focus();
});

function handleFiles(list: FileList | undefined, v: EditorView, e: Event): boolean {
  const files = Array.from(list ?? []).filter((f) => f.type.startsWith("image/"));
  if (files.length === 0) return false;
  e.preventDefault();
  e.stopPropagation();
  // a drop goes where it was dropped, a paste at the cursor
  const dropped = e instanceof DragEvent ? v.posAtCoords({ x: e.clientX, y: e.clientY }) : null;
  let at = dropped ?? v.state.selection.main.head;
  const path = shownPath;
  for (const f of files) {
    emit("image", f, (md) => {
      // the image is saved asynchronously: if another file is open by now the
      // link is not inserted there (the image is still in the workspace)
      if (shownPath !== path) return;
      const pos = Math.min(at, v.state.doc.length);
      v.dispatch({ changes: { from: pos, insert: md }, selection: { anchor: pos + md.length } });
      at = pos + md.length;
    });
  }
  return true;
}

/** Smallest single change turning `a` into `b`, so the cursor and scroll survive */
function diff(a: string, b: string) {
  let from = 0;
  const max = Math.min(a.length, b.length);
  while (from < max && a.charCodeAt(from) === b.charCodeAt(from)) from++;
  let endA = a.length;
  let endB = b.length;
  while (endA > from && endB > from && a.charCodeAt(endA - 1) === b.charCodeAt(endB - 1)) {
    endA--;
    endB--;
  }
  return { from, to: endA, insert: b.slice(from, endB) };
}

watch(
  () => [props.path, props.text] as const,
  ([path, text]) => {
    const v = view.value;
    if (!v || !makeState) return;
    if (path !== shownPath) {
      // Another file: a fresh state with its own undo history. Dispatching the
      // new text into the old state let ⌘Z bring back the previous file's text
      // and save it over this one.
      saved.set(shownPath, { state: v.state, top: v.scrollDOM.scrollTop });
      shownPath = path;
      lastEmitted = null;
      const back = saved.get(path);
      // a kept state is only reused while the file still has the same text;
      // if it changed meanwhile (a task ticked, a file re-added) start afresh
      if (back && textOf(back.state) === text) {
        // the theme may have changed while the state was put away
        v.setState(back.state);
        if (themeCompartment && themes) v.dispatch({ effects: themeCompartment.reconfigure(props.dark ? themes.dark : themes.light) });
        requestAnimationFrame(() => (v.scrollDOM.scrollTop = back.top));
      } else {
        v.setState(makeState(text));
        v.scrollDOM.scrollTop = 0;
      }
      return;
    }
    // our own keystroke coming back: nothing to do, and no 2.5 MB toString per key
    if (text === lastEmitted) return;
    if (textOf(v.state) === text) return;
    // Same file changed outside the editor (a task ticked in the preview).
    // Kept out of the undo history: undo should not reach past it into a
    // state the preview no longer matches. Compared in CodeMirror's own "\n"
    // form, where a line break is one position.
    const change = diff(v.state.doc.toString(), toEditorText(text));
    if (change.from === change.to && !change.insert) {
      // only the line endings differ (the file was replaced with a converted copy): start afresh
      v.setState(makeState(text));
      return;
    }
    v.dispatch({ changes: change, annotations: addToHistory?.of(false) });
  },
);
watch(
  () => props.dark,
  (d) => {
    if (view.value && themeCompartment && themes) view.value.dispatch({ effects: themeCompartment.reconfigure(d ? themes.dark : themes.light) });
  },
);
onBeforeUnmount(() => view.value?.destroy());
</script>

<template>
  <div class="relative h-full min-h-0">
    <div ref="host" class="h-full" />
    <p v-if="loading" class="text-muted absolute inset-0 grid place-items-center text-[13px]">Loading editor…</p>
  </div>
</template>
