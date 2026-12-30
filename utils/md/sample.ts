// The sample workspace: a few linked documents that exercise every feature,
// two images and one deliberately missing image.
import type { WsFile } from "./vfs";

const README = `---
title: Welcome to mdview
tags: [sample, markdown]
updated: 2026-12-27
---

# Welcome to mdview

This is a sample workspace: three documents and two images, opened exactly as
if you had dropped their folder here. Use the file list on the left, the
contents on the right, or press <kbd>⌘</kbd> <kbd>K</kbd> to search.

> [!TIP]
> Open **Settings → Style** to change how any element looks, or pick a preset.
> Switch to **Edit** to change this text and watch the preview follow.

## Text

Paragraphs with **bold**, *italic*, ~~struck~~, \`inline code\`, a
[link to the guide](guide/flavours.md), a [[Notes|wiki link]] and a footnote.[^fn]
Bare links become clickable: https://commonmark.org.

- [x] Read Markdown, GitHub, Obsidian, Pandoc and MkDocs flavours
- [x] Resolve links and images inside folders and zips
- [ ] Click a box: the source changes too

| Flavour     | Callouts | Wiki links | Math |
|-------------|:--------:|:----------:|-----:|
| GitHub      | ✓        |            | ✓    |
| Obsidian    | ✓        | ✓          | ✓    |
| Pandoc      | divs     |            | ✓    |
| MkDocs      | ✓        |            | ✓    |

## Images

Images next to the document load from the workspace:

![Diagram of the rendering pipeline](images/pipeline.svg)

This one is referenced but was never added, so it shows a slot. Drop any image
on it (or click it) and it is filed under the name the document expects:

![Screenshot of the result](images/screenshot.png)

## Code

\`\`\`ts title="render.ts"
export function render(src: string): string {
  const tokens = parse(src);      // markdown-it
  return sanitize(toHtml(tokens)); // DOMPurify
}
\`\`\`

\`\`\`python
def fib(n: int) -> int:
    return n if n < 2 else fib(n - 1) + fib(n - 2)
\`\`\`

## Math

Euler's identity $e^{i\\pi} + 1 = 0$ inline, and a display equation:

$$
\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}
$$

## Diagrams

\`\`\`mermaid
flowchart LR
  A[Drop files] --> B{Markdown?}
  B -- yes --> C[Parse and sanitise]
  B -- image --> D[Workspace]
  C --> E[Render]
  D --> E
\`\`\`

> [!NOTE]
> Nothing you open here leaves your browser. Files are remembered on this
> device until you choose **Delete workspace**. Open something else and it
> gets a workspace of its own; switch between them on the workspace name.

[^fn]: Footnotes collect at the end of the document, with links back.
`;

const FLAVOURS = `# Flavours

mdview reads the syntax of the major Markdown dialects. Pick one under
**Settings → Syntax**, or keep *Everything*.

[Back to the welcome page](../README.md#text)

## Obsidian

> [!question]- A foldable callout with a *custom* title
> Callouts take any type: note, tip, warning, danger, bug, example, quote…

> [!example] Embeds
> ![[Notes#Ideas]]

Highlights look ==like this==, tags like #research/markdown, and %%this comment
is hidden%% comments disappear.

## MkDocs

!!! warning "Admonitions"
    Indented four spaces, with an optional title.

???+ success "Collapsible, open by default"
    Click the title to fold it.

## Pandoc and Docusaurus

::: {.important}
A fenced div whose class is a callout type renders as a callout.
:::

:::tip[Docusaurus style]
Same idea, different spelling.
:::

Term
: A definition list explains a term.

Water is H~2~O, and E = mc^2^. ++Inserted++ text and an *[HTML]* abbreviation:
HTML.

*[HTML]: HyperText Markup Language

## Attributes {#attrs .custom}

Headings can carry their own id, as this one does: [jump to it](#attrs).

## Emoji

:rocket: :sparkles: :+1:
`;

const NOTES = `# Notes

A short note that the guide embeds with \`![[Notes#Ideas]]\`.

## Ideas

- Embedding a section of another note shows just that section.
- Links like [[Flavours]] resolve by name anywhere in the workspace.

![Waves](../images/waves.svg)
`;

const PIPELINE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 720 180" font-family="system-ui, sans-serif" font-size="15">
  <defs><marker id="a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 10 5 0 10z" fill="#0a6e55"/></marker></defs>
  <rect width="720" height="180" rx="14" fill="#f3f5f2"/>
  <g fill="#fff" stroke="#0a6e55" stroke-width="1.5">
    <rect x="30" y="60" width="130" height="60" rx="10"/><rect x="215" y="60" width="130" height="60" rx="10"/>
    <rect x="400" y="60" width="130" height="60" rx="10"/><rect x="585" y="60" width="110" height="60" rx="10"/>
  </g>
  <g fill="#111314" text-anchor="middle">
    <text x="95" y="95">Files, zip</text><text x="280" y="95">Parse</text><text x="465" y="95">Sanitise</text><text x="640" y="95">Render</text>
  </g>
  <g stroke="#0a6e55" stroke-width="1.5" marker-end="url(#a)"><path d="M160 90h50"/><path d="M345 90h50"/><path d="M530 90h50"/></g>
  <text x="360" y="155" fill="#5b6164" text-anchor="middle" font-size="13">all in your browser</text>
</svg>`;

const WAVES_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 140">
  <rect width="600" height="140" rx="12" fill="#0d0f10"/>
  <path d="M0 80 C 75 40, 150 120, 225 80 S 375 40, 450 80 S 560 110, 600 70" fill="none" stroke="#5cc9a0" stroke-width="3"/>
  <path d="M0 95 C 90 60, 160 130, 250 95 S 400 60, 480 95 S 570 120, 600 90" fill="none" stroke="#5cc9a0" stroke-opacity=".45" stroke-width="2"/>
</svg>`;

export function sampleFiles(): WsFile[] {
  const svg = (s: string) => new Blob([s], { type: "image/svg+xml" });
  return [
    { path: "README.md", kind: "md", text: README, size: README.length },
    { path: "guide/flavours.md", kind: "md", text: FLAVOURS, size: FLAVOURS.length },
    { path: "guide/Notes.md", kind: "md", text: NOTES, size: NOTES.length },
    { path: "images/pipeline.svg", kind: "image", blob: svg(PIPELINE_SVG), size: PIPELINE_SVG.length },
    { path: "images/waves.svg", kind: "image", blob: svg(WAVES_SVG), size: WAVES_SVG.length },
  ];
}
