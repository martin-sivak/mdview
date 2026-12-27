// Open from a URL: a raw Markdown file, a zip, a GitHub file or a whole GitHub
// repository (or one folder of it). Everything is fetched by the browser; the
// source must allow cross-origin requests (GitHub's raw and API hosts do).
import { isImage, isMarkdown, normalize } from "./paths";
import { makeFile, readZip, LIMITS, type WsFile } from "./vfs";

export const REMOTE_LIMITS = { files: 400, bytes: 80 * 1024 * 1024 };

export type RemoteTarget =
  | { kind: "github-tree"; owner: string; repo: string; ref?: string; path: string }
  | { kind: "github-file"; owner: string; repo: string; ref: string; path: string; raw: string }
  | { kind: "url"; url: string };

export function parseTarget(input: string): RemoteTarget {
  let s = input.trim();
  if (!/^https?:\/\//i.test(s)) s = "https://" + s;
  const u = new URL(s);
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("Only http(s) links can be opened");
  const parts = u.pathname.split("/").filter(Boolean).map(decodeURIComponent);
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
  } catch {
    throw new Error(`Could not fetch ${new URL(url).host}. The site may not allow other sites to read its files (CORS), or you are offline.`);
  }
  if (res.status === 403 && /api\.github\.com/.test(url) && res.headers.get("x-ratelimit-remaining") === "0") {
    const reset = Number(res.headers.get("x-ratelimit-reset")) * 1000;
    const mins = reset ? Math.max(1, Math.ceil((reset - Date.now()) / 60000)) : 60;
    throw new Error(`GitHub allows 60 unauthenticated API requests an hour from your network and they are used up. Try again in about ${mins} min, or open a single file's link.`);
  }
  if (res.status === 404) throw new Error("Not found (404). Private repositories cannot be opened without signing in to GitHub.");
  if (!res.ok) throw new Error(`The server answered ${res.status} ${res.statusText}`);
  return res;
}

async function readCapped(res: Response, max: number): Promise<Uint8Array> {
  const len = Number(res.headers.get("content-length"));
  if (len && len > max) throw new Error(`The file is ${(len / 1048576).toFixed(0)} MB; the limit is ${(max / 1048576).toFixed(0)} MB`);
  const buf = new Uint8Array(await res.arrayBuffer());
  if (buf.byteLength > max) throw new Error("The file is too large");
  return buf;
}

function nameFromUrl(url: string): string {
  const p = new URL(url).pathname.split("/").filter(Boolean).pop() ?? "document.md";
  return decodeURIComponent(p);
}

export async function loadRemote(input: string, f: Fetcher = fetch, onProgress?: (done: number, total: number) => void): Promise<RemoteResult> {
  const t = parseTarget(input);
  if (t.kind === "github-file") {
    const res = await get(t.raw, f);
    const bytes = await readCapped(res, LIMITS.file);
    const name = t.path.split("/").pop()!;
    const file = makeFile(isMarkdown(name) ? name : name + ".md", bytes);
    return { files: [file], entry: file.path, baseUrl: t.raw, label: `${t.owner}/${t.repo}: ${t.path}`, skipped: [] };
  }
  if (t.kind === "url") {
    const res = await get(t.url, f);
    const bytes = await readCapped(res, LIMITS.zipTotal);
    const type = res.headers.get("content-type") ?? "";
    const isZip = /zip/.test(type) || /\.zip$/i.test(new URL(t.url).pathname) || (bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03);
    if (isZip) {
      const { files, skipped } = await readZip(bytes);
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
  for (const e of wanted) {
    if (picked.length >= REMOTE_LIMITS.files || bytes + (e.size ?? 0) > REMOTE_LIMITS.bytes) {
      skipped.push(e.path);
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
      try {
        const res = await get(rawUrl(t.owner, t.repo, ref!, e.path), f);
        files.push(makeFile(e.path.slice(prefix.length), await readCapped(res, LIMITS.file)));
      } catch {
        skipped.push(e.path);
      }
      onProgress?.(++done, picked.length);
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  return { files, label: `${t.owner}/${t.repo}${t.path ? "/" + t.path : ""}`, skipped };
}
