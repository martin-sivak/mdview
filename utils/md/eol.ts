/**
 * Line endings of a document, kept through editing. CodeMirror splits its text
 * on any line break and joins it back with "\n", so a CRLF file turned into LF
 * on its first keystroke (and undo could not make it unedited again). The
 * editor keeps CodeMirror's own "\n" inside (pasted LF text still splits into
 * lines) and joins with the file's ending whenever it hands the text out.
 */
export type LineEnding = "\n" | "\r\n" | "\r";

/** The file's line ending: CRLF if it has any, else a lone CR (old Mac files), else LF */
export function lineEnding(text: string): LineEnding {
  if (text.includes("\r\n")) return "\r\n";
  return text.includes("\r") ? "\r" : "\n";
}

/** Text in CodeMirror's form ("\n" only), as positions in its document count it */
export function toEditorText(text: string): string {
  return text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text;
}

/**
 * The editor's side of it, given CodeMirror's state module (loaded lazily by
 * the editor, so only its types are imported here): `of(doc)` fixes a new
 * state's line ending from its initial text, `textOf(state)` hands the text
 * out with that ending.
 */
export function eolSupport(cm: Pick<typeof import("@codemirror/state"), "Facet">) {
  const facet = cm.Facet.define<LineEnding, LineEnding>({ combine: (v) => v[0] ?? "\n" });
  return {
    of: (doc: string) => facet.of(lineEnding(doc)),
    textOf: (state: import("@codemirror/state").EditorState) => state.doc.sliceString(0, state.doc.length, state.facet(facet)),
  };
}
