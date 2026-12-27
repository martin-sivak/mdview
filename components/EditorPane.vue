<script setup lang="ts">
// Markdown source editor (CodeMirror 6, loaded when editing starts).
// Pasting or dropping an image stores it in the workspace and inserts a link.
import { onBeforeUnmount, onMounted, ref, shallowRef, watch } from "vue";
import type { EditorView } from "@codemirror/view";

const props = defineProps<{ path: string; text: string; dark: boolean }>();
const emit = defineEmits<{ change: [text: string]; topLine: [line: number]; image: [file: File, insert: (md: string) => void] }>();

const host = ref<HTMLElement | null>(null);
const view = shallowRef<EditorView | null>(null);
const loading = ref(true);
let themeCompartment: import("@codemirror/state").Compartment | null = null;
let themes: { light: import("@codemirror/state").Extension; dark: import("@codemirror/state").Extension } | null = null;

onMounted(async () => {
  const [{ EditorView, keymap, lineNumbers, highlightActiveLine, drawSelection }, { EditorState, Compartment }, { markdown, markdownLanguage }, { languages }, cmds, lang, search, { oneDark }] =
    await Promise.all([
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
  const state = EditorState.create({
    doc: props.text,
    extensions: [
      lineNumbers(),
      highlightActiveLine(),
      drawSelection(),
      cmds.history(),
      lang.indentOnInput(),
      search.highlightSelectionMatches(),
      keymap.of([...cmds.defaultKeymap, ...cmds.historyKeymap, ...search.searchKeymap, cmds.indentWithTab]),
      markdown({ base: markdownLanguage, codeLanguages: languages }),
      EditorView.lineWrapping,
      base,
      themeCompartment.of(props.dark ? themes.dark : themes.light),
      EditorView.updateListener.of((u) => {
        if (u.docChanged) emit("change", u.state.doc.toString());
      }),
      EditorView.domEventHandlers({
        scroll: (_e, v) => {
          const block = v.lineBlockAtHeight(v.scrollDOM.scrollTop);
          emit("topLine", v.state.doc.lineAt(block.from).number - 1);
        },
        paste: (e, v) => handleFiles(e.clipboardData?.files, v, e),
        drop: (e, v) => handleFiles(e.dataTransfer?.files, v, e),
      }),
    ],
  });
  view.value = new EditorView({ state, parent: host.value! });
  loading.value = false;
  view.value.focus();
});

function handleFiles(list: FileList | undefined, v: EditorView, e: Event): boolean {
  const files = Array.from(list ?? []).filter((f) => f.type.startsWith("image/"));
  if (files.length === 0) return false;
  e.preventDefault();
  e.stopPropagation();
  for (const f of files) {
    emit("image", f, (md) => {
      const pos = v.state.selection.main.head;
      v.dispatch({ changes: { from: pos, insert: md }, selection: { anchor: pos + md.length } });
    });
  }
  return true;
}

// external changes (task toggles, another file) replace the content
watch(
  () => [props.path, props.text] as const,
  ([, text]) => {
    const v = view.value;
    if (!v || v.state.doc.toString() === text) return;
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: text } });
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
