// Small patches for the unload backup. A big document's full text does not
// fit the synchronous localStorage backup, but the edits made since its last
// save do: the backup stores just the changed spans, and applies them only to
// the very text they were made from (same length and checksum). Plain
// TypeScript, unit tested.

export interface Span {
  /** Start of the replaced range in the base text */
  at: number;
  /** Characters replaced */
  del: number;
  /** Replacement */
  ins: string;
}

export interface TextPatch {
  /** Length and checksum of the text the patch applies to */
  base: number;
  hash: number;
  /** Ordered, non-overlapping */
  spans: Span[];
}

/** Most spans in one patch (more scattered edits are saved sooner instead); the real limit is the backup's size in bytes */
export const MAX_SPANS = 2048;
/** Ranges shorter than this are replaced whole rather than searched for common text */
const SMALL = 256;
const PROBE = 48;

/** FNV-1a over UTF-16 code units: cheap, and enough to tell a different base text */
export function checksum(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * The spans where `text` differs from `base`, or null when that takes more
 * than `max` spans. Linear-ish: strip the common prefix and suffix, then split
 * the rest at a stretch of the base found again in the text (native indexOf)
 * and recurse. Any split gives a correct patch; good splits give small ones.
 */
export function diffSpans(base: string, text: string, max = MAX_SPANS): Span[] | null {
  const out: Span[] = [];
  // each split searches the text once: cap them so unrelated texts stay linear-ish
  let splits = 0;
  const stack: [number, number, number, number][] = [[0, base.length, 0, text.length]];
  // depth first, left before right, so spans come out in order
  while (stack.length) {
    let [b0, b1, t0, t1] = stack.pop()!;
    const pre = commonPrefix(base, b0, b1, text, t0, t1);
    b0 += pre;
    t0 += pre;
    const suf = commonSuffix(base, b0, b1, text, t0, t1);
    b1 -= suf;
    t1 -= suf;
    if (b0 === b1 && t0 === t1) continue;
    const big = b1 - b0 > SMALL && t1 - t0 > SMALL;
    // out of search budget with a large range left: too scattered to back up as a patch
    if (big && splits >= max * 8 && (b1 - b0 > 65536 || t1 - t0 > 65536)) return null;
    const split = big && splits < max * 8 ? anchor(base, b0, b1, text, t0, t1) : null;
    if (split) {
      splits++;
      const [bm, tm] = split;
      stack.push([bm, b1, tm, t1], [b0, bm, t0, tm]);
      continue;
    }
    if (out.length >= max) return null;
    out.push({ at: b0, del: b1 - b0, ins: text.slice(t0, t1) });
  }
  return out;
}

const BLOCK = 4096;

/**
 * Length of the common start of base[b0,b1) and text[t0,t1). Block-wise first:
 * comparing slices is a native memory compare, which keeps a keystroke in a
 * 2.5 MB document cheap; then character by character inside the last block.
 */
function commonPrefix(base: string, b0: number, b1: number, text: string, t0: number, t1: number): number {
  const n = Math.min(b1 - b0, t1 - t0);
  let i = 0;
  while (i + BLOCK <= n && base.slice(b0 + i, b0 + i + BLOCK) === text.slice(t0 + i, t0 + i + BLOCK)) i += BLOCK;
  while (i < n && base.charCodeAt(b0 + i) === text.charCodeAt(t0 + i)) i++;
  return i;
}

function commonSuffix(base: string, b0: number, b1: number, text: string, t0: number, t1: number): number {
  const n = Math.min(b1 - b0, t1 - t0);
  let i = 0;
  while (i + BLOCK <= n && base.slice(b1 - i - BLOCK, b1 - i) === text.slice(t1 - i - BLOCK, t1 - i)) i += BLOCK;
  while (i < n && base.charCodeAt(b1 - 1 - i) === text.charCodeAt(t1 - 1 - i)) i++;
  return i;
}

/** First position of `probe` lying wholly inside text[lo,hi) */
function find(text: string, probe: string, lo: number, hi: number): number | undefined {
  if (hi - lo < probe.length) return undefined;
  const i = text.slice(lo, hi).indexOf(probe);
  return i < 0 ? undefined : lo + i;
}

/** A position in base[b0,b1) whose next PROBE characters occur in text[t0,t1) */
function anchor(base: string, b0: number, b1: number, text: string, t0: number, t1: number): [number, number] | null {
  // several places, at uneven fractions: a probe that lands on an edit is not found,
  // and evenly spaced edits (a replace-all) would sit under every dyadic fraction
  for (const f of [0.5, 0.382, 0.618, 0.236, 0.764, 0.146, 0.854, 0.09, 0.91]) {
    const bm = b0 + Math.floor((b1 - b0 - PROBE) * f);
    if (bm < b0 || bm + PROBE > b1) continue;
    const probe = base.slice(bm, bm + PROBE);
    // Repetitive text ("Line 123…" next to "Line 1230…") has the probe in
    // several places: look first near where it would be if the edits were
    // small, so the two halves line up; then anywhere in the range.
    const expected = t0 + (bm - b0);
    const drift = Math.abs(t1 - t0 - (b1 - b0)) + 1024;
    // searches stay inside the range: indexOf alone would scan to the end of a 2.5 MB text for every miss
    const tm = find(text, probe, Math.max(t0, expected - drift), Math.min(t1, expected + drift + PROBE)) ?? find(text, probe, t0, t1);
    if (tm !== undefined) return [bm, tm];
  }
  return null;
}

/** Characters a patch adds to the backup */
export function patchSize(spans: Span[]): number {
  return spans.reduce((n, s) => n + s.ins.length + 24, 0);
}

export function makePatch(base: string, text: string, max = MAX_SPANS): TextPatch | null {
  const spans = diffSpans(base, text, max);
  return spans ? { base: base.length, hash: checksum(base), spans } : null;
}

/** Apply a patch, or undefined if `base` is not the text it was made from */
export function applyPatch(base: string, p: TextPatch): string | undefined {
  if (!p || !Array.isArray(p.spans) || base.length !== p.base || checksum(base) !== p.hash) return undefined;
  const parts: string[] = [];
  let pos = 0;
  for (const s of p.spans) {
    if (!s || typeof s.ins !== "string" || !(s.at >= pos) || !(s.del >= 0) || s.at + s.del > base.length) return undefined;
    parts.push(base.slice(pos, s.at), s.ins);
    pos = s.at + s.del;
  }
  parts.push(base.slice(pos));
  return parts.join("");
}
