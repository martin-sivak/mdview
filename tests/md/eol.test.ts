// Line endings survive editing: CodeMirror joins lines with "\n", so a CRLF
// file used to become LF on its first keystroke, stay "edited" after undo, and
// export as LF. These run the editor's own helpers on real CodeMirror states.
import { describe, expect, it } from "vitest";
import { EditorState, Facet, type Transaction } from "@codemirror/state";
import { history, undo } from "@codemirror/commands";
import { eolSupport, lineEnding, mixedEndings, toEditorText } from "../../utils/md/eol";

const eol = eolSupport({ Facet });
const make = (doc: string) => EditorState.create({ doc, extensions: [history(), eol.of(doc)] });
function run(state: EditorState, cmd: typeof undo): EditorState {
  let next = state;
  cmd({ state, dispatch: (tr: Transaction) => (next = tr.state) });
  return next;
}
const crlf = "# Title\r\n\r\nFirst line\r\nSecond line\r\n";

describe("line endings in the editor", () => {
  it("detects CRLF, lone CR and LF", () => {
    expect(lineEnding(crlf)).toBe("\r\n");
    expect(lineEnding("a\rb\r")).toBe("\r");
    expect(lineEnding("a\nb\n")).toBe("\n");
    expect(lineEnding("no breaks")).toBe("\n");
  });
  it("a CRLF file comes out unchanged before any edit", () => {
    expect(eol.textOf(make(crlf))).toBe(crlf);
  });
  it("an edit keeps \\r\\n everywhere, including in pasted LF text", () => {
    let s = make(crlf);
    s = s.update({ changes: { from: s.doc.length, insert: "Z" } }).state;
    s = s.update({ changes: { from: 0, insert: "pasted\nfrom a Mac\n" } }).state;
    const out = eol.textOf(s);
    expect(out).toBe("pasted\r\nfrom a Mac\r\n" + crlf + "Z");
    expect(out.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  });
  it("edited and undone, the text is byte-identical to the file", () => {
    let s = make(crlf);
    s = s.update({ changes: { from: s.doc.length, insert: "Z" } }).state;
    expect(eol.textOf(s)).toBe(crlf + "Z");
    s = run(s, undo);
    expect(eol.textOf(s)).toBe(crlf);
  });
  it("a lone-CR file stays lone CR", () => {
    let s = make("a\rb\r");
    s = s.update({ changes: { from: 1, insert: "!" } }).state;
    expect(eol.textOf(s)).toBe("a!\rb\r");
  });
  it("an LF file stays LF", () => {
    let s = make("a\nb\n");
    s = s.update({ changes: { from: 1, insert: "!\r\n" } }).state;
    expect(eol.textOf(s)).toBe("a!\n\nb\n");
  });
  it("positions of an outside change are counted in the editor's form", () => {
    // a task ticked in the preview: the diff is made against toEditorText, where a break is one position
    const s = make("- [ ] a\r\n- [ ] b\r\n");
    const target = toEditorText("- [ ] a\r\n- [x] b\r\n");
    expect(target).toBe("- [ ] a\n- [x] b\n");
    const from = s.doc.toString().indexOf("[ ] b") + 1;
    const next = s.update({ changes: { from, to: from + 1, insert: "x" } }).state;
    expect(next.doc.toString()).toBe(target);
    expect(eol.textOf(next)).toBe("- [ ] a\r\n- [x] b\r\n");
  });
});

describe("mixed line endings (round 9)", () => {
  const mixed = "# Mixed\r\n\r\nline b\nline c\rline d\r\n";
  it("is detected", () => {
    expect(lineEnding(mixed)).toBe("\r\n");
    expect(mixedEndings(mixed)).toBe(true);
    expect(mixedEndings(crlf)).toBe(false);
    expect(mixedEndings("a\rb\nc")).toBe(true);
    expect(mixedEndings("a\nb\n")).toBe(false);
  });
  it("comes out as opened, and undo back to it is byte-identical", () => {
    let s = make(mixed);
    expect(eol.textOf(s)).toBe(mixed);
    s = s.update({ changes: { from: s.doc.length, insert: "Z" } }).state;
    // a real edit writes the main ending throughout
    expect(eol.textOf(s)).toBe("# Mixed\r\n\r\nline b\r\nline c\r\nline d\r\nZ");
    s = run(s, undo);
    expect(eol.textOf(s)).toBe(mixed);
  });
});
