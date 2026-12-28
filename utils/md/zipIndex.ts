// Reading zips, for local files (vfs.ts readZip) and links (linkZip.ts) alike.
// One parser lists the entries, decodes their names, refuses entries that
// share data, and inflates what it accepts under a per-entry limit and an
// overall budget that counts every inflated byte. Handing the inflating to
// fflate's unzip meant two parsers that disagreed (on names, for one), and a
// crafted zip slipped between them: thousands of entries pointing at one
// small stream that expands to megabytes froze the tab for minutes.
import { Inflate } from "fflate";

export interface ZipEntry {
  name: string;
  method: number;
  compSize: number;
  size: number;
  /** Local header position, already corrected for any data before the zip (self-extracting archives) */
  localOffset: number;
  encrypted: boolean;
}

// ------------------------------------------------------------------ names ---

let crcTable: Uint32Array | null = null;
function crc32(b: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// IBM code page 437, bytes 0x80-0xFF: the default for zip names without the UTF-8 flag
const CP437 = "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0";

/**
 * Decode an entry name. With the UTF-8 flag: UTF-8. Without it, many tools
 * (macOS Finder and ditto, Info-ZIP) still write UTF-8, so valid UTF-8 is
 * taken as such; anything else is CP437, the format's original encoding.
 */
export function decodeName(raw: Uint8Array, utf8Flag: boolean): string {
  if (utf8Flag) return new TextDecoder("utf-8").decode(raw);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(raw);
  } catch {
    let s = "";
    for (const b of raw) s += b < 0x80 ? String.fromCharCode(b) : CP437[b - 0x80];
    return s;
  }
}

// -------------------------------------------------------------- directory ---

function u64(dv: DataView, at: number): number {
  return dv.getUint32(at, true) + dv.getUint32(at + 4, true) * 0x100000000;
}

export function readEntries(b: Uint8Array): ZipEntry[] {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  // the end-of-central-directory record is within the last 64 KB + 22 bytes
  let eocd = -1;
  for (let i = b.length - 22; i >= Math.max(0, b.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Not a readable zip");
  let count = dv.getUint16(eocd + 10, true);
  let cdSize = dv.getUint32(eocd + 12, true);
  let cdOffset = dv.getUint32(eocd + 16, true);
  let cdEnd = eocd;
  // ZIP64: the real values are in a record found through a locator just before
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc < 0 || dv.getUint32(loc, true) !== 0x07064b50) throw new Error("Not a readable zip");
    let z = u64(dv, loc + 8);
    // a self-extracting stub shifts this offset too: look just before the locator
    if (z + 56 > b.length || dv.getUint32(z, true) !== 0x06064b50) z = loc - 56;
    if (z < 0 || dv.getUint32(z, true) !== 0x06064b50) throw new Error("Not a readable zip");
    count = u64(dv, z + 32);
    cdSize = u64(dv, z + 40);
    cdOffset = u64(dv, z + 48);
    cdEnd = z;
  }
  // data before the archive (a self-extracting stub) shifts every offset
  const shift = cdEnd - cdSize - cdOffset;
  const delta = shift > 0 && cdOffset + shift + 4 <= b.length && dv.getUint32(cdOffset + shift, true) === 0x02014b50 ? shift : 0;
  let at = cdOffset + delta;
  const out: ZipEntry[] = [];
  for (let n = 0; n < count; n++) {
    if (at + 46 > b.length || dv.getUint32(at, true) !== 0x02014b50) throw new Error("Not a readable zip");
    const flags = dv.getUint16(at + 8, true);
    const nameLen = dv.getUint16(at + 28, true);
    const extraLen = dv.getUint16(at + 30, true);
    const raw = b.subarray(at + 46, at + 46 + nameLen);
    let compSize = dv.getUint32(at + 20, true);
    let size = dv.getUint32(at + 24, true);
    let localOffset = dv.getUint32(at + 42, true);
    let name = decodeName(raw, !!(flags & 0x800));
    for (let x = at + 46 + nameLen, end = Math.min(x + extraLen, b.length); x + 4 <= end;) {
      const id = dv.getUint16(x, true);
      const len = dv.getUint16(x + 2, true);
      const d = x + 4;
      if (d + len > end) break;
      if (id === 0x0001) {
        // ZIP64 sizes and offset, present only for the fields that overflowed
        let p = d;
        if (size === 0xffffffff && p + 8 <= d + len) ((size = u64(dv, p)), (p += 8));
        if (compSize === 0xffffffff && p + 8 <= d + len) ((compSize = u64(dv, p)), (p += 8));
        if (localOffset === 0xffffffff && p + 8 <= d + len) localOffset = u64(dv, p);
      } else if (id === 0x7075 && len > 5 && b[d] === 1 && dv.getUint32(d + 1, true) === crc32(raw)) {
        // Info-ZIP Unicode Path: the UTF-8 name, valid while it matches the plain one
        try {
          name = new TextDecoder("utf-8", { fatal: true }).decode(b.subarray(d + 5, d + len));
        } catch {
          /* keep the plain name */
        }
      }
      x = d + len;
    }
    out.push({ name, method: dv.getUint16(at + 10, true), compSize, size, localOffset: localOffset + delta, encrypted: !!(flags & 1) });
    at += 46 + nameLen + extraLen + dv.getUint16(at + 32, true);
  }
  return out;
}

/** Where an entry's compressed data lies, or null if its local header is not where the directory says */
export function dataRange(b: Uint8Array, e: ZipEntry): [number, number] | null {
  const lo = e.localOffset;
  if (lo + 30 > b.length) return null;
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (dv.getUint32(lo, true) !== 0x04034b50) return null;
  const start = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
  if (start + e.compSize > b.length) return null;
  return [start, start + e.compSize];
}

/**
 * Indexes of entries that share bytes with another entry (or whose header is
 * missing). A real zip never shares data; the first entry of a set is kept.
 * Keyed by index, never by name, so no decoding difference can hide one.
 */
export function overlappingEntries(b: Uint8Array, entries: ZipEntry[]): Set<number> {
  const bad = new Set<number>();
  const spans: { i: number; from: number; to: number }[] = [];
  entries.forEach((e, i) => {
    const r = dataRange(b, e);
    if (!r) bad.add(i);
    else spans.push({ i, from: e.localOffset, to: r[1] });
  });
  spans.sort((x, y) => x.from - y.from || x.i - y.i);
  let end = -1;
  for (const s of spans) {
    if (s.from < end) bad.add(s.i);
    else end = s.to;
  }
  return bad;
}

// ------------------------------------------------------------- extracting ---

export interface ExtractLimits {
  /** Largest output allowed for this entry */
  entry: (name: string) => number;
  /** All kept entries together */
  total: number;
  /** Every byte inflated, kept or not */
  budget: number;
  maxEntries: number;
  /** Skip reasons */
  tooLarge: (name: string, cap: number) => string;
  overTotal: (name: string) => string;
  /** Workspace rules for what is not a file at all (junk, empty paths) */
  isJunk: (name: string) => boolean;
  normalize: (name: string) => string;
}

export interface Extracted {
  files: Record<string, Uint8Array>;
  /** Readable reasons, one per entry */
  skipped: string[];
  /** Entries beyond maxEntries (reported as one line by the caller) */
  over: number;
}

/** Inflate, stopping once the output passes `max`; `meter.used` counts every byte produced */
function inflateCapped(data: Uint8Array, max: number, meter: { used: number }): Uint8Array | null {
  const chunks: Uint8Array[] = [];
  let total = 0;
  let over = false;
  const inf = new Inflate((chunk) => {
    total += chunk.length;
    meter.used += chunk.length;
    if (total > max) {
      over = true;
      throw new Error("over");
    }
    chunks.push(chunk);
  });
  try {
    if (data.length === 0) inf.push(new Uint8Array(0), true);
    // Deflate expands at most ~1032x, and one push inflates its whole piece
    // before the size check sees it: pieces are sized so a push can only
    // overshoot `max` by a little (256 bytes in -> at most ~260 KB out)
    const step = Math.min(16384, Math.max(256, Math.floor(max / 1032)));
    for (let i = 0; i < data.length && !over; i += step) inf.push(data.subarray(i, i + step), i + step >= data.length);
  } catch (e) {
    if (!over) throw e;
  }
  if (over) return null;
  const out = new Uint8Array(total);
  let o = 0;
  for (const c of chunks) {
    out.set(c, o);
    o += c.length;
  }
  return out;
}

const notAFile = (name: string) => name.endsWith("/") || name.endsWith("\\") || /(^|[/\\])\.{1,2}$/.test(name);

/** The work, one entry per step, so the async driver can let the page breathe between entries */
function* steps(bytes: Uint8Array, lim: ExtractLimits, res: Extracted): Generator<void> {
  const entries = readEntries(bytes);
  const shared = overlappingEntries(bytes, entries);
  const meter = { used: 0 };
  let total = 0;
  let count = 0;
  for (const [index, e] of entries.entries()) {
    const name = e.name;
    if (notAFile(name) || !lim.normalize(name) || lim.isJunk(name)) continue;
    if (/\.zip$/i.test(name)) {
      res.skipped.push(`${name} (nested zip)`);
      continue;
    }
    if (++count > lim.maxEntries) {
      res.over++;
      continue;
    }
    if (e.encrypted) {
      res.skipped.push(`${name} (encrypted)`);
      continue;
    }
    if (e.method !== 0 && e.method !== 8) {
      res.skipped.push(`${name} (unsupported compression)`);
      continue;
    }
    if (shared.has(index)) {
      res.skipped.push(`${name} (damaged)`);
      continue;
    }
    const cap = lim.entry(name);
    // declared sizes first: nothing is inflated for an entry that admits it is too big
    if (e.size > cap) {
      res.skipped.push(lim.tooLarge(name, cap));
      continue;
    }
    if (total + e.size > lim.total || meter.used >= lim.budget) {
      res.skipped.push(lim.overTotal(name));
      continue;
    }
    const [from, to] = dataRange(bytes, e)!;
    const data = bytes.subarray(from, to);
    // Then the real size. A declared size buys at most itself plus 1 KB of
    // inflating: an entry claiming 10 KB that holds a 10 MB stream is
    // damaged, and is stopped after 11 KB instead of costing 1000x the work.
    const declared = e.size + 1024;
    const room = Math.min(cap, declared, lim.total - total, lim.budget - meter.used);
    let out: Uint8Array | null = null;
    let damaged = false;
    try {
      if (e.method === 0) {
        out = data.length > room ? null : data.slice();
        meter.used += data.length;
      } else out = inflateCapped(data, room, meter);
    } catch {
      damaged = true;
    }
    if (damaged) res.skipped.push(`${name} (damaged)`);
    else if (!out) res.skipped.push(room === declared ? `${name} (damaged)` : room < cap ? lim.overTotal(name) : lim.tooLarge(name, cap));
    else {
      total += out.length;
      res.files[name] = out;
    }
    yield;
  }
}

export function extractZipSync(bytes: Uint8Array, lim: ExtractLimits): Extracted {
  const res: Extracted = { files: {}, skipped: [], over: 0 };
  for (const _ of steps(bytes, lim, res));
  return res;
}

/** Same, giving the event loop a turn every ~30 ms so a large local zip does not freeze the page */
export async function extractZip(bytes: Uint8Array, lim: ExtractLimits): Promise<Extracted> {
  const res: Extracted = { files: {}, skipped: [], over: 0 };
  let last = performance.now();
  for (const _ of steps(bytes, lim, res)) {
    if (performance.now() - last > 30) {
      await new Promise((r) => setTimeout(r, 0));
      last = performance.now();
    }
  }
  return res;
}
