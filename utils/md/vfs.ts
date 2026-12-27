// The workspace: an in-memory set of files keyed by normalised path.
// Markdown is kept as text, everything else as a Blob.
import { unzip, unzipSync, type Unzipped, type UnzipFileInfo } from "fflate";
import { isImage, isMarkdown, mimeOf, normalize, stripCommonRoot, extname } from "./paths";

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
  /** Uncompressed bytes accepted from one zip (zip-bomb guard) */
  zipTotal: 512 * 1024 * 1024,
  /** Largest single file taken from a zip or a drop */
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
  skipped: string[];
}

function zipFilter(skipped: string[]) {
  let total = 0;
  let count = 0;
  return (f: UnzipFileInfo) => {
    if (f.name.endsWith("/") || isJunk(f.name)) return false;
    if (extname(f.name) === "zip") {
      skipped.push(`${f.name} (nested zip)`);
      return false;
    }
    if (++count > LIMITS.zipEntries) {
      if (count === LIMITS.zipEntries + 1) skipped.push(`entries beyond ${LIMITS.zipEntries}`);
      return false;
    }
    if (f.originalSize > LIMITS.file || total + f.originalSize > LIMITS.zipTotal) {
      skipped.push(`${f.name} (too large)`);
      return false;
    }
    total += f.originalSize;
    return true;
  };
}

function collect(entries: Unzipped, skipped: string[], prefix: string): ZipResult {
  const names = Object.keys(entries);
  const strip = stripCommonRoot(names);
  const files = names.map((n) => makeFile(prefix + strip(n), entries[n]!));
  return { files, skipped };
}

/** Read a zip. `prefix` places its contents in a folder (used when several zips are dropped). */
export function readZip(bytes: Uint8Array, prefix = ""): Promise<ZipResult> {
  const skipped: string[] = [];
  return new Promise((resolve, reject) => {
    unzip(bytes, { filter: zipFilter(skipped) }, (err, data) => {
      if (err) reject(new Error(`Not a readable zip: ${err.message}`));
      else resolve(collect(data, skipped, prefix));
    });
  });
}

/** Synchronous variant for tests and workers */
export function readZipSync(bytes: Uint8Array, prefix = ""): ZipResult {
  const skipped: string[] = [];
  return collect(unzipSync(bytes, { filter: zipFilter(skipped) }), skipped, prefix);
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
      // README / index first among files
      const rank = (s: string) => (/^(readme|index)\./i.test(s) ? 0 : 1);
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
