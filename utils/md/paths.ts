// Paths inside a workspace are POSIX-style, relative to the workspace root,
// without a leading slash: "docs/guide/intro.md".

export const MD_EXTENSIONS = ["md", "markdown", "mdown", "mkd", "mkdn", "mdwn", "mdx", "qmd", "rmd", "txt"];
export const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "avif", "svg", "svgz", "bmp", "ico", "apng"];

const MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
  apng: "image/apng",
};

export function extname(path: string): string {
  const base = basename(path);
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(i + 1).toLowerCase() : "";
}

export function basename(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(i + 1) : path;
}

/** Name without extension: "notes/My Page.md" -> "My Page" */
export function stem(path: string): string {
  const base = basename(path);
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(0, i) : base;
}

export function dirname(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(0, i) : "";
}

export function isMarkdown(path: string): boolean {
  return MD_EXTENSIONS.includes(extname(path));
}

export function isImage(path: string): boolean {
  return IMAGE_EXTENSIONS.includes(extname(path));
}

export function mimeOf(path: string): string {
  return MIME[extname(path)] ?? "application/octet-stream";
}

/** Collapse ".", "..", repeated and back slashes; never climbs above the root. */
export function normalize(path: string): string {
  const out: string[] = [];
  for (const part of path.replace(/\\/g, "/").split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") out.pop();
    else out.push(part);
  }
  return out.join("/");
}

export function join(...parts: string[]): string {
  return normalize(parts.filter(Boolean).join("/"));
}

/** True for references that point outside the workspace (schemes, protocol-relative). */
export function isExternal(ref: string): boolean {
  return /^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith("//");
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export interface ResolvedRef {
  path: string;
  hash: string;
  query: string;
}

/**
 * Resolve a link or image reference written in `fromFile` to a workspace path.
 * Returns null for external URLs and pure in-page anchors. Handles
 * `<angle brackets>`, percent-encoding, `?query` and `#hash`, and leading "/"
 * (taken as the workspace root, as GitHub and most static-site tools do).
 */
export function resolveRef(fromFile: string, ref: string): ResolvedRef | null {
  let r = ref.trim();
  if (r.startsWith("<") && r.endsWith(">")) r = r.slice(1, -1);
  if (!r || r.startsWith("#") || isExternal(r)) return null;
  let hash = "";
  let query = "";
  const h = r.indexOf("#");
  if (h >= 0) {
    hash = safeDecode(r.slice(h + 1));
    r = r.slice(0, h);
  }
  const q = r.indexOf("?");
  if (q >= 0) {
    query = r.slice(q + 1);
    r = r.slice(0, q);
  }
  r = safeDecode(r);
  const path = r.startsWith("/") ? normalize(r) : join(dirname(fromFile), r);
  return { path, hash, query };
}

/** Relative reference from one workspace file to another (for rewriting on export). */
export function relativeTo(fromFile: string, target: string): string {
  const from = dirname(fromFile).split("/").filter(Boolean);
  const to = target.split("/");
  let i = 0;
  while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
  return [...Array(from.length - i).fill(".."), ...to.slice(i)].join("/");
}

/** Strip the folder all paths share (a zip of "project/..." shows as "..."). */
export function stripCommonRoot(paths: string[]): (p: string) => string {
  if (paths.length === 0) return (p) => p;
  const split = paths.map((p) => p.split("/"));
  if (split.some((s) => s.length < 2)) return (p) => p;
  const first = split[0]![0];
  if (!split.every((s) => s[0] === first)) return (p) => p;
  return (p) => p.slice(first!.length + 1);
}

/**
 * The address-bar hash for a workspace document: "#/docs/a%23b.md#Heading".
 * Each path segment is encoded with encodeURIComponent, so "#", "?" and "%" in
 * file names survive; encodeURI left "#" alone and the name was cut there.
 */
export function docHash(path: string, anchor = ""): string {
  return `#/${path.split("/").map(encodeURIComponent).join("/")}${anchor ? "#" + encodeURIComponent(anchor) : ""}`;
}

/** Inverse of docHash. Older encodeURI-built hashes decode the same way. */
export function parseDocHash(h: string): { path: string; hash: string } | null {
  if (!h.startsWith("#/")) return null;
  const rest = h.slice(2);
  // a "#" inside a name is always encoded, so the first raw "#" starts the anchor
  const i = rest.indexOf("#");
  const path = (i >= 0 ? rest.slice(0, i) : rest).split("/").map(safeDecode).join("/");
  const hash = i >= 0 ? safeDecode(rest.slice(i + 1)) : "";
  return { path, hash };
}

/** README or index directly inside `dir` (any case, any Markdown extension); README wins. */
export function folderEntry(dir: string, paths: Iterable<string>): string | undefined {
  const prefix = dir ? dir + "/" : "";
  let index: string | undefined;
  for (const p of paths) {
    if (!p.startsWith(prefix) || p.includes("/", prefix.length) || !isMarkdown(p)) continue;
    const s = stem(p).toLowerCase();
    if (s === "readme") return p;
    if (s === "index") index ??= p;
  }
  return index;
}

/**
 * Key under which two names are the same file on a case-insensitive disk
 * (macOS APFS/HFS+, Windows): case folded the full Unicode way (toUpperCase
 * first, so "ß" matches "SS" and "ﬁ" matches "FI") and canonically decomposed
 * (NFC and NFD "café" match). Accents are kept: APFS keeps "é" and "e" apart.
 */
export function clashKey(name: string): string {
  return name.normalize("NFD").toUpperCase().toLowerCase().normalize("NFD");
}
