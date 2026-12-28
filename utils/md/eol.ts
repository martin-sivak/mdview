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

/** Whether the text uses more than one kind of line break */
export function mixedEndings(text: string, eol: LineEnding = lineEnding(text)): boolean {
  if (eol === "\r\n") return /\r(?!\n)|(?<!\r)\n/.test(text);
  return eol === "\r" && text.includes("\n");
}

interface Eol {
  eol: LineEnding;
  /** A file with mixed line breaks, kept as opened (and in the editor's form) */
  original?: string;
  originalForm?: string;
}

/**
 * The editor's side of it, given CodeMirror's state module (loaded lazily by
 * the editor, so only its types are imported here): `of(doc)` fixes a new
 * state's line ending from its initial text, `textOf(state)` hands the text
 * out with that ending. A file with mixed endings is written with its main
 * one once edited, but while its text is back to what was opened (an edit
 * undone) it comes out byte for byte as opened, so it is not "edited".
 */
export function eolSupport(cm: Pick<typeof import("@codemirror/state"), "Facet">) {
  const facet = cm.Facet.define<Eol, Eol>({ combine: (v) => v[0] ?? { eol: "\n" } });
  return {
    of: (doc: string) => {
      const eol = lineEnding(doc);
      return facet.of(mixedEndings(doc, eol) ? { eol, original: doc, originalForm: toEditorText(doc) } : { eol });
    },
    textOf: (state: import("@codemirror/state").EditorState) => {
      const { eol, original, originalForm } = state.facet(facet);
      // the length first: the full comparison only when it can match
      if (original !== undefined && state.doc.length === originalForm!.length && state.doc.toString() === originalForm) return original;
      return state.doc.sliceString(0, state.doc.length, eol);
    },
  };
}
