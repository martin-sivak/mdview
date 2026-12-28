// Open from a URL: a raw Markdown file, a zip, a GitHub file or a whole GitHub
// repository (or one folder of it). Everything is fetched by the browser; the
// source must allow cross-origin requests (GitHub's raw and API hosts do).
import { isImage, isMarkdown, normalize } from "./paths";
import { makeFile, type WsFile } from "./vfs";
import { readLinkZip } from "./linkZip";

export const REMOTE_LIMITS = {
  files: 400,
  /** One Markdown document fetched from a link. Real documents are far smaller;
   *  anything bigger is a mistake or an attempt to exhaust the tab's memory. */
  doc: 10 * 1024 * 1024,
  /** One image (or other file) from a link */
  image: 20 * 1024 * 1024,
  /** Everything one link brings in, uncompressed (and the most a zip download may be) */
  total: 50 * 1024 * 1024,
};

export type RemoteTarget =
  | { kind: "github-tree"; owner: string; repo: string; ref?: string; path: string }
  | { kind: "github-file"; owner: string; repo: string; ref: string; path: string; raw: string }
  | { kind: "url"; url: string };

export function parseTarget(input: string): RemoteTarget {
  let s = input.trim();
  if (!s) throw new Error("Enter a link to open");
  // Check the scheme before adding one: prefixing "https://" to "ftp://x" or
  // "javascript:…" turned them into odd hosts and confusing errors. A bare
  // host ("github.com/owner/repo") gets https://; "host:port/…" counts as bare.
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(s)?.[1]?.toLowerCase();
  const bareWithPort = scheme && /^[a-z0-9.-]+:\d+(\/|$)/i.test(s);
  if (scheme && !bareWithPort && scheme !== "http" && scheme !== "https") throw new Error("Only http:// and https:// links can be opened");
  if (!/^https?:\/\//i.test(s)) s = "https://" + s.replace(/^\/+/, "");
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new Error("That does not look like a link. Enter an address such as https://github.com/owner/repo");
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("Only http:// and https:// links can be opened");
  if (!u.hostname.includes(".") && u.hostname !== "localhost" && !u.hostname.startsWith("["))
    throw new Error("That does not look like a link. Enter an address such as https://github.com/owner/repo");
  const parts = u.pathname.split("/").filter(Boolean).map(safeDecode);
  if (u.hostname === "github.com" && parts.length >= 2) {
    const [owner, repo] = [parts[0]!, parts[1]!.replace(/\.git$/, "")];
    if (parts.length === 2) return { kind: "github-tree", owner, repo, path: "" };
    if (parts[2] === "tree" && parts[3]) return { kind: "github-tree", owner, repo, ref: parts[3], path: parts.slice(4).join("/") };
    if ((parts[2] === "blob" || parts[2] === "raw") && parts[3] && parts.length > 4) {
      const path = parts.slice(4).join("/");
      return { kind: "github-file", owner, repo, ref: parts[3], path, raw: rawUrl(owner, repo, parts[3], path) };
    }
  }
  if (u.hostname === "raw.githubusercontent.com" && parts.length >= 4) {
    // raw URLs are already fetchable; keep them generic so relative links resolve against them
    return { kind: "url", url: u.href };
  }
  return { kind: "url", url: u.href };
}

export function rawUrl(owner: string, repo: string, ref: string, path: string): string {
  return `https://raw.githubusercontent.com/${owner}/${repo}/${encodeURIComponent(ref).replace(/%2F/g, "/")}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

export interface RemoteResult {
  files: WsFile[];
  /** Document to open first */
  entry?: string;
  /** For single documents: resolve relative links against this URL */
  baseUrl?: string;
  label: string;
  skipped: string[];
}

type Fetcher = typeof fetch;

async function get(url: string, f: Fetcher, init?: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await f(url, { credentials: "omit", referrerPolicy: "no-referrer", ...init });
  } catch (e) {
    // a cancelled request is not a network problem: let the caller see it as such
    if (init?.signal?.aborted || (e as Error)?.name === "AbortError") throw e;
    throw new Error(`Could not fetch ${new URL(url).host}. The site may not allow other sites to read its files (CORS), or you are offline.`);
  }
  if (res.status === 403 && /api\.github\.com/.test(url) && res.headers.get("x-ratelimit-remaining") === "0") {
    const reset = Number(res.headers.get("x-ratelimit-reset")) * 1000;
    const mins = reset ? Math.max(1, Math.ceil((reset - Date.now()) / 60000)) : 60;
    throw new Error(
      `GitHub allows 60 unauthenticated API requests an hour from your network and they are used up. Try again in about ${mins} min, or open a single file's link.`,
    );
  }
  if (res.status === 404) throw new Error("Not found (404). Private repositories cannot be opened without signing in to GitHub.");
  if (!res.ok) throw new Error(`The server answered ${res.status} ${res.statusText}`);
  return res;
}

const MB = 1048576;
const tooLarge = (max: number) => new Error(`That file is larger than ${Math.round(max / MB)} MB`);

/**
 * Read a response body, stopping as soon as it passes `max` bytes. The whole
 * body used to be buffered before the size check, so a huge (or endless,
 * chunked) file crashed the tab. `pickMax` may lower or raise the cap once the
 * first bytes are in (a zip is recognised by its signature). A declared
 * Content-Length over the cap is refused before anything is read.
 */
export async function readCapped(res: Response, max: number, pickMax?: (head: Uint8Array) => number): Promise<Uint8Array> {
  const len = Number(res.headers.get("content-length"));
  const ceiling = pickMax ? Math.max(max, pickMax(new Uint8Array([0x50, 0x4b, 0x03, 0x04]))) : max;
  if (len && len > ceiling) throw tooLarge(ceiling);
  if (!res.body) {
    const buf = new Uint8Array(await res.arrayBuffer());
    const cap = pickMax ? pickMax(buf) : max;
    if (buf.byteLength > cap) throw tooLarge(cap);
    return buf;
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let cap = max;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (chunks.length === 0 && pickMax) cap = pickMax(value);
      total += value.byteLength;
      if (total > cap) throw tooLarge(cap);
      chunks.push(value);
    }
  } catch (e) {
    // stop the download; an abort from the caller's signal also ends up here
    reader.cancel().catch(() => {});
    throw e;
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

const isZipHead = (b: Uint8Array) => b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03;

function nameFromUrl(url: string): string {
  const p = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "document.md";
  return safeDecode(p);
}

/** A malformed %-escape in a pasted link is kept as written rather than thrown */
function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export async function loadRemote(
  input: string,
  base: Fetcher = fetch,
  onProgress?: (done: number, total: number) => void,
  signal?: AbortSignal,
): Promise<RemoteResult> {
  const t = parseTarget(input);
  // every request shares the caller's signal, so closing the dialog stops the
  // whole download (a repository can be hundreds of requests)
  const f: Fetcher = signal ? (url, init) => base(url, { ...init, signal }) : base;
  if (t.kind === "github-file") {
    const res = await get(t.raw, f);
    const bytes = await readCapped(res, REMOTE_LIMITS.doc);
    const name = t.path.split("/").pop()!;
    const file = makeFile(isMarkdown(name) ? name : name + ".md", bytes);
    return { files: [file], entry: file.path, baseUrl: t.raw, label: `${t.owner}/${t.repo}: ${t.path}`, skipped: [] };
  }
  if (t.kind === "url") {
    const res = await get(t.url, f);
    const type = res.headers.get("content-type") ?? "";
    const saysZip = /zip/.test(type) || /\.zip$/i.test(new URL(t.url).pathname);
    // a zip keeps the zip limit; anything else is one document, capped at 10 MB
    const bytes = await readCapped(res, REMOTE_LIMITS.doc, (head) => (saysZip || isZipHead(head) ? REMOTE_LIMITS.total : REMOTE_LIMITS.doc));
    const isZip = saysZip || isZipHead(bytes);
    if (isZip) {
      // link zips get the link limits, checked entry by entry (see linkZip.ts)
      const { files, skipped } = readLinkZip(bytes, REMOTE_LIMITS);
      if (files.length === 0)
        throw new Error(
          skipped.length
            ? `Nothing in that zip could be opened. Skipped: ${skipped.slice(0, 3).join(", ")}${skipped.length > 3 ? "…" : ""}`
            : "That zip is empty",
        );
      return { files, label: nameFromUrl(t.url), skipped };
    }
    if (/text\/html/.test(type) && !isMarkdown(nameFromUrl(t.url))) {
      throw new Error("That link is a web page, not a Markdown file. Use the link to the raw file (on GitHub: the Raw button).");
    }
    const name = nameFromUrl(t.url);
    const file = makeFile(isMarkdown(name) ? name : `${name || "document"}.md`, bytes);
    return { files: [file], entry: file.path, baseUrl: res.url || t.url, label: name, skipped: [] };
  }

  // whole repository or folder: one API call for the tree, then raw files
  let ref = t.ref;
  if (!ref) {
    const meta = (await (await get(`https://api.github.com/repos/${t.owner}/${t.repo}`, f)).json()) as { default_branch?: string };
    ref = meta.default_branch ?? "main";
  }
  const tree = (await (await get(`https://api.github.com/repos/${t.owner}/${t.repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`, f)).json()) as {
    tree?: { path: string; type: string; size?: number }[];
    truncated?: boolean;
  };
  const prefix = t.path ? normalize(t.path) + "/" : "";
  const skipped: string[] = [];
  if (tree.truncated) skipped.push("the repository is too large for GitHub to list completely; some files are missing");
  const wanted = (tree.tree ?? []).filter(
    (e) => e.type === "blob" && e.path.startsWith(prefix) && (isMarkdown(e.path) || isImage(e.path)) && !/(^|\/)(node_modules|\.git)\//.test(e.path),
  );
  // Markdown first, then images, until the limits are hit
  wanted.sort((a, b) => Number(isImage(a.path)) - Number(isImage(b.path)));
  const picked: typeof wanted = [];
  let bytes = 0;
  const capOf = (path: string) => (isMarkdown(path) ? REMOTE_LIMITS.doc : REMOTE_LIMITS.image);
  const name = (path: string) => path.slice(prefix.length);
  for (const e of wanted) {
    if ((e.size ?? 0) > capOf(e.path)) {
      skipped.push(`${name(e.path)} (larger than ${Math.round(capOf(e.path) / MB)} MB)`);
      continue;
    }
    if (picked.length >= REMOTE_LIMITS.files) {
      skipped.push(`${name(e.path)} (more than ${REMOTE_LIMITS.files} files)`);
      continue;
    }
    if (bytes + (e.size ?? 0) > REMOTE_LIMITS.total) {
      skipped.push(`${name(e.path)} (the files from one link may total ${Math.round(REMOTE_LIMITS.total / MB)} MB)`);
      continue;
    }
    bytes += e.size ?? 0;
    picked.push(e);
  }
  if (picked.length === 0) throw new Error("No Markdown files found there");
  const files: WsFile[] = [];
  let done = 0;
  const queue = [...picked];
  const worker = async () => {
    for (let e = queue.shift(); e; e = queue.shift()) {
      if (signal?.aborted) return;
      try {
        const res = await get(rawUrl(t.owner, t.repo, ref!, e.path), f);
        // the listed size is checked above; this holds even if the file changed since
        files.push(makeFile(name(e.path), await readCapped(res, capOf(e.path))));
      } catch (err) {
        skipped.push(
          `${name(e.path)} (${/larger than/.test((err as Error)?.message) ? `larger than ${Math.round(capOf(e.path) / MB)} MB` : "could not be fetched"})`,
        );
      }
      onProgress?.(++done, picked.length);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  signal?.throwIfAborted();
  if (!files.some((f) => f.kind === "md"))
    throw new Error(`None of the Markdown files there could be opened. Skipped: ${skipped.slice(0, 3).join(", ")}${skipped.length > 3 ? "…" : ""}`);
  return { files, label: `${t.owner}/${t.repo}${t.path ? "/" + t.path : ""}`, skipped };
}

// Control characters, and the invisible marks that reorder or hide text
// (bidi overrides, zero-width characters), let a crafted name or ?url= value
// rewrite what a confirm() or toast appears to say
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]+/g;

/** A file name or other untrusted text, made safe to show in a message */
export function displayText(s: string, max = 80): string {
  const t = s.replace(INVISIBLE, " ").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1) + "…" : t;
}

/** How a link is named in a message: host and path from the parsed URL, never the raw input */
export function displayUrl(input: string, max = 80): string {
  let u: URL;
  try {
    const t = parseTarget(input);
    u = new URL(t.kind === "url" ? t.url : `https://github.com/${t.owner}/${t.repo}${t.path ? "/" + t.path : ""}`);
  } catch {
    return "this link";
  }
  // The end of the host is the part that says who runs the site, so a long
  // host is shortened from the left ("…aaaa.evil.example") and only the path
  // from the right; "raw.githubusercontent.com.aaaa…" hid the real domain.
  const hostMax = Math.min(60, max - 10);
  let host = displayText(u.host, Infinity);
  if (host.length > hostMax) host = "…" + host.slice(host.length - hostMax + 1);
  // left percent-encoded: decoded, a path with spaces could read as a sentence
  const path = u.pathname === "/" ? "" : u.pathname;
  return host + displayText(path, Math.max(10, max - host.length));
}
