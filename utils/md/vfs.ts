// The workspace: an in-memory set of files keyed by normalised path.
// Markdown is kept as text, everything else as a Blob.
import { Gunzip } from "fflate";
import { isImage, isMarkdown, mimeOf, normalize, stripCommonRoot } from "./paths";
import { extractZip, extractZipSync, type Extracted, type ExtractLimits } from "./zipIndex";

export type FileKind = "md" | "image" | "other";

export interface WsFile {
  path: string;
  kind: FileKind;
  /** Markdown source (kind "md") */
  text?: string;
  /** Raw bytes for images and other files */
  blob?: Blob;
  size: number;
  /** Set when edited in the app and not yet downloaded */
  dirty?: boolean;
}

export const LIMITS = {
  /** Largest single file taken from a drop (zip entries: LOCAL_ZIP_LIMITS) */
  file: 64 * 1024 * 1024,
  /** Most entries accepted from one zip */
  zipEntries: 10000,
};

export function kindOf(path: string): FileKind {
  if (isMarkdown(path)) return "md";
  if (isImage(path)) return "image";
  return "other";
}

/** Junk that archives and file managers add */
export function isJunk(path: string): boolean {
  return /(^|\/)(__MACOSX|\.git|node_modules)(\/|$)/.test(path) || /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(path) || /(^|\/)\._/.test(path);
}

/** Decode text honouring a BOM; UTF-8 by default, Windows-1252 if the bytes are not valid UTF-8. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  const body = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? bytes.subarray(3) : bytes;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(body);
  } catch {
    return new TextDecoder("windows-1252").decode(body);
  }
}

export function makeFile(path: string, bytes: Uint8Array): WsFile {
  const p = normalize(path);
  const kind = kindOf(p);
  if (kind === "md") return { path: p, kind, text: decodeText(bytes), size: bytes.byteLength };
  return { path: p, kind, blob: new Blob([bytes as BlobPart], { type: mimeOf(p) }), size: bytes.byteLength };
}

export interface ZipResult {
  files: WsFile[];
  /** Human-readable reasons, a few of which may stand for many entries */
  skipped: string[];
  /** How many entries were left out (one "entries beyond …" line can be thousands) */
  skippedCount: number;
}

interface FilterState {
  skipped: string[];
  over: number;
}

/**
 * Local zips are the user's own files, but a few hundred KB can still hold
 * gigabytes of text that would run the tab out of memory: Markdown and other
 * files up to 20 MB each, images 64 MB, 256 MB kept, 512 MB inflated in all
 * (every byte counts, kept or not). The reading is shared with link zips
 * (zipIndex.ts).
 */
export const LOCAL_ZIP_LIMITS = { doc: 20 * 1024 * 1024, image: 64 * 1024 * 1024, total: 256 * 1024 * 1024, budget: 512 * 1024 * 1024 };

function localLimits(over: Partial<typeof LOCAL_ZIP_LIMITS> = {}): ExtractLimits {
  const l = { ...LOCAL_ZIP_LIMITS, ...over };
  return {
    entry: (name) => (isImage(name) ? l.image : l.doc),
    total: l.total,
    budget: l.budget,
    maxEntries: LIMITS.zipEntries,
    tooLarge: (name) => `${name} (too large)`,
    overTotal: (name) => `${name} (too large)`,
    isJunk: (n) => isJunk(n),
    normalize: (n) => normalize(n),
  };
}

function collect(entries: Record<string, Uint8Array>, st: FilterState, prefix: string): ZipResult {
  const names = Object.keys(entries);
  const strip = stripCommonRoot(names);
  const paths = names.map((n) => normalize(strip(n)));
  const dirs = new Set<string>();
  for (const p of paths) for (let i = p.indexOf("/"); i > 0; i = p.indexOf("/", i + 1)) dirs.add(p.slice(0, i));
  const files: WsFile[] = [];
  const skipped = [...st.skipped];
  paths.forEach((p, i) => {
    if (!p) return;
    // an entry that is also a folder of other entries ("a" next to "a/b.md") cannot be a file
    if (dirs.has(p)) {
      skipped.push(`${prefix + p} (a folder has the same name)`);
      return;
    }
    files.push(makeFile(prefix + p, entries[names[i]!]!));
  });
  const clashes = skipped.length - st.skipped.length;
  if (st.over) skipped.push(`${st.over} entries beyond the first ${LIMITS.zipEntries}`);
  return { files, skipped, skippedCount: st.skipped.length + clashes + st.over };
}

/** Turn already-inflated zip entries into workspace files (same rules as readZip) */
export function collectZip(entries: Record<string, Uint8Array>, skipped: string[], prefix = "", over = 0): ZipResult {
  return collect(entries, { skipped, over }, prefix);
}

/** Read a zip. `prefix` places its contents in a folder (used when several zips are dropped). */
export async function readZip(bytes: Uint8Array, prefix = "", limits?: Partial<typeof LOCAL_ZIP_LIMITS>): Promise<ZipResult> {
  let r: Extracted;
  try {
    r = await extractZip(bytes, localLimits(limits));
  } catch (e) {
    throw new Error((e as Error).message === "Not a readable zip" ? "Not a readable zip" : `Not a readable zip: ${(e as Error).message}`);
  }
  return collect(r.files, { skipped: r.skipped, over: r.over }, prefix);
}

/** Synchronous variant for tests and workers; `limits` lets tests check the rules with small sizes */
export function readZipSync(bytes: Uint8Array, prefix = "", limits?: Partial<typeof LOCAL_ZIP_LIMITS>): ZipResult {
  const r = extractZipSync(bytes, localLimits(limits));
  return collect(r.files, { skipped: r.skipped, over: r.over }, prefix);
}

/** Sorted list helpers */
export function sortPaths(paths: string[]): string[] {
  return [...paths].sort((a, b) => {
    const da = a.split("/");
    const db = b.split("/");
    const n = Math.min(da.length, db.length);
    for (let i = 0; i < n; i++) {
      const lastA = i === da.length - 1;
      const lastB = i === db.length - 1;
      if (da[i] === db[i]) continue;
      // folders before files at the same level
      if (lastA !== lastB) return lastA ? 1 : -1;
      // README first among files, then index (a root README beats a root index.md)
      const rank = (s: string) => (/^readme\./i.test(s) ? 0 : /^index\./i.test(s) ? 1 : 2);
      if (lastA && lastB && rank(da[i]!) !== rank(db[i]!)) return rank(da[i]!) - rank(db[i]!);
      return da[i]!.localeCompare(db[i]!, undefined, { numeric: true, sensitivity: "base" });
    }
    return da.length - db.length;
  });
}

/** The file to open first: a root README/index, else the first Markdown file. */
export function pickEntry(paths: string[]): string | undefined {
  const md = sortPaths(paths.filter(isMarkdown));
  return (
    md.find((p) => /^(readme|index)\.[^/]+$/i.test(p)) ??
    md.find((p) => /(^|\/)(readme|index)\.[^/]+$/i.test(p)) ??
    md[0]
  );
}

/**
 * "a/b.md" -> "a/b (2).md", "a/b (3).md", … until `exists` says no. Folders
 * have no extension: "v1.2" -> "v1.2 (2)", not "v1 (2).2".
 */
export function uniquePath(path: string, exists: (p: string) => boolean, opts: { folder?: boolean } = {}): string {
  if (!exists(path)) return path;
  const slash = path.lastIndexOf("/");
  const dir = path.slice(0, slash + 1);
  const base = path.slice(slash + 1);
  const dot = opts.folder ? -1 : base.lastIndexOf(".");
  const [name, ext] = dot > 0 ? [base.slice(0, dot), base.slice(dot)] : [base, ""];
  for (let i = 2; ; i++) {
    const p = `${dir}${name} (${i})${ext}`;
    if (!exists(p)) return p;
  }
}

/** Top-level names (files and folders) used by a set of paths */
export function topNames(paths: Iterable<string>): Set<string> {
  const out = new Set<string>();
  for (const p of paths) out.add(p.split("/")[0]!);
  return out;
}

/** If every path lies in one top folder, that folder's name (it is then stripped when opening) */
export function singleTopFolder(paths: string[]): string | undefined {
  if (paths.length === 0) return undefined;
  const first = paths[0]!.split("/")[0]!;
  return paths.every((p) => p.startsWith(first + "/")) ? first : undefined;
}

// ------------------------------------------------------- what bytes really are --

/** What a file's first bytes say it is, whatever its name or reported type */
export type Sniffed = { kind: "raster"; mime: string } | { kind: "svg" } | { kind: "gzip" } | { kind: "unknown" };

const startsWith = (b: Uint8Array, sig: number[], at = 0) => sig.every((x, i) => b[at + i] === x);
const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.subarray(from, to));

/**
 * Sniff the first bytes (512 are plenty). Images are shown by what they are,
 * not by their name: SVG (or HTML) bytes saved as "pic.png" must never reach
 * the page as an active document.
 */
export function sniff(head: Uint8Array): Sniffed {
  if (startsWith(head, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: "raster", mime: "image/png" };
  if (startsWith(head, [0xff, 0xd8, 0xff])) return { kind: "raster", mime: "image/jpeg" };
  if (ascii(head, 0, 6) === "GIF87a" || ascii(head, 0, 6) === "GIF89a") return { kind: "raster", mime: "image/gif" };
  if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WEBP") return { kind: "raster", mime: "image/webp" };
  if (ascii(head, 4, 8) === "ftyp" && /^avi[fs]$/.test(ascii(head, 8, 12))) return { kind: "raster", mime: "image/avif" };
  if (ascii(head, 0, 2) === "BM" && head.length >= 14) return { kind: "raster", mime: "image/bmp" };
  if (startsWith(head, [0, 0, 1, 0]) || startsWith(head, [0, 0, 2, 0])) return { kind: "raster", mime: "image/x-icon" };
  if (startsWith(head, [0x1f, 0x8b])) return { kind: "gzip" };
  if (looksLikeSvg(decodeText(head))) return { kind: "svg" };
  return { kind: "unknown" };
}

/** Text whose first markup (after BOM, whitespace, prolog and comments) is <svg, <?xml or <!DOCTYPE svg */
export function looksLikeSvg(text: string): boolean {
  let t = text.replace(/^\uFEFF/, "");
  for (;;) {
    t = t.trimStart();
    const m = /^<!--[\s\S]*?-->/.exec(t);
    if (!m) break;
    t = t.slice(m[0].length);
  }
  return /^<(svg[\s>/]|\?xml|!doctype\s+svg)/i.test(t);
}

/** Decompress gzip (.svgz), giving up past `limit` bytes so a small file cannot expand without bound */
export function gunzipLimited(bytes: Uint8Array, limit = LIMITS.file): Uint8Array | undefined {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let over = false;
  const g = new Gunzip((chunk) => {
    total += chunk.length;
    if (total > limit) {
      over = true;
      throw new Error("too large");
    }
    chunks.push(chunk);
  });
  try {
    // feed in pieces so the size check runs before much is inflated
    for (let i = 0; i < bytes.length && !over; i += 4096) g.push(bytes.subarray(i, i + 4096), i + 4096 >= bytes.length);
  } catch {
    return undefined;
  }
  if (over) return undefined;
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}
