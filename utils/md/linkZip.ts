// Zips opened from a link get tighter limits than local files: anyone can
// craft a link, and a few hundred KB of deflated zeros can claim to be (or
// really be) a 60 MB README that freezes the tab on every visit. Sizes
// declared in the central directory are checked before anything is inflated,
// and inflation itself stops at the limit, because declared sizes can lie.
import { isImage, isMarkdown, normalize } from "./paths";
import { collectZip, isJunk, LIMITS, type ZipResult } from "./vfs";
import { extractZipSync } from "./zipIndex";

export interface LinkZipLimits {
  /** One Markdown or text entry */
  doc: number;
  /** One image (or any other file) */
  image: number;
  /** All entries together, uncompressed */
  total: number;
  /** Every byte inflated, kept or not (default: total + 20%). Entries that
   *  turn out too big or damaged are still work done; without this a zip of
   *  many such entries kept the tab busy for minutes. */
  budget?: number;
}

const MB = 1048576;
const mb = (n: number) => `${Math.round(n / MB)} MB`;

export function readLinkZip(bytes: Uint8Array, limits: LinkZipLimits): ZipResult {
  const r = extractZipSync(bytes, {
    entry: (name) => (isMarkdown(name) || !isImage(name) ? limits.doc : limits.image),
    total: limits.total,
    budget: limits.budget ?? Math.round(limits.total * 1.2),
    maxEntries: LIMITS.zipEntries,
    tooLarge: (name, cap) => `${name} (larger than ${mb(cap)})`,
    overTotal: (name) => `${name} (the files from one link may total ${mb(limits.total)})`,
    isJunk,
    normalize,
  });
  return collectZip(r.files, r.skipped, "", r.over);
}
