// YAML (--- ... ---) and TOML (+++ ... +++) front matter, as used by Jekyll,
// Hugo, Obsidian, MkDocs, Quarto, Docusaurus and others.
import { parse as parseYaml } from "yaml";
import { parse as parseToml } from "smol-toml";

export interface FrontMatter {
  format: "yaml" | "toml";
  raw: string;
  data: Record<string, unknown> | null;
  error?: string;
}

export interface Split {
  frontMatter: FrontMatter | null;
  body: string;
  /** Lines removed from the top, so source line numbers can be mapped back */
  lineOffset: number;
}

const YAML_RE = /^---[ \t]*\r?\n([\s\S]*?)\r?\n(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/;
const TOML_RE = /^\+\+\+[ \t]*\r?\n([\s\S]*?)\r?\n\+\+\+[ \t]*(?:\r?\n|$)/;

export function splitFrontMatter(src: string): Split {
  const text = src.charCodeAt(0) === 0xfeff ? src.slice(1) : src;
  for (const [re, format] of [
    [YAML_RE, "yaml"],
    [TOML_RE, "toml"],
  ] as const) {
    const m = re.exec(text);
    if (!m) continue;
    const raw = m[1]!;
    let data: Record<string, unknown> | null = null;
    let error: string | undefined;
    try {
      const v = format === "yaml" ? parseYaml(raw, { maxAliasCount: 100 }) : parseToml(raw);
      data = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
      if (!data) error = "Front matter is not a key-value map";
    } catch (e) {
      error = (e as Error).message.split("\n")[0];
    }
    // a YAML block that does not parse as a map is most likely a thematic break
    // followed by a setext heading, not front matter: leave it in the body
    if (format === "yaml" && !data) continue;
    return {
      frontMatter: { format, raw, data, error },
      body: text.slice(m[0].length),
      lineOffset: m[0].split("\n").length - 1,
    };
  }
  return { frontMatter: null, body: text, lineOffset: 0 };
}

/** The document title front matter declares, if any */
export function titleOf(fm: FrontMatter | null): string | undefined {
  const t = fm?.data?.title;
  return typeof t === "string" && t.trim() ? t.trim() : undefined;
}
