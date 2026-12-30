// Content of the /guide page, rendered by mdview itself.

export const GUIDE_INTRO = `# Guide

mdview shows Markdown the way its author meant it to look: one file or a whole
project, in any of the major dialects, with images, links between documents,
math and diagrams. It runs entirely in your browser.
`;

export const GUIDE_SECTIONS: { id: string; md: string }[] = [
  {
    id: "open",
    md: `## Opening files

| How | What happens |
|---|---|
| **Drag and drop** anywhere | Files, folders and zips. With a workspace open, drop on the **left half** to replace it or the **right half** to add to it. |
| **Open → Files or zip** (⌘O) | Pick one or more \`.md\`, \`.markdown\`, \`.mdx\`, \`.qmd\` files, images, or zips. |
| **Open → Folder** | Pick a folder; everything inside is read, subfolders included. |
| **Open → Link** | A raw \`.md\` file, a \`.zip\`, a file on GitHub, or a whole GitHub repository or folder. |
| **Open → Paste**, or paste anywhere | Paste Markdown text to open it as a document; paste a link to open it. |
| \`?url=\` in the address | \`mdview.martin-sivak.com/?url=https://github.com/owner/repo\` opens that link directly, so you can share a rendered view. |

When a folder or zip opens, mdview shows its \`README\` or \`index\` first.
Archive clutter (\`__MACOSX\`, \`.DS_Store\`, \`.git\`) is skipped.

> [!NOTE]
> Links are fetched by your browser, so the site must allow it. GitHub does.
> GitHub allows about 60 repository listings an hour per network without
> signing in; single files are not limited.
`,
  },
  {
    id: "read",
    md: `## Reading

- **Files** are listed on the left (⌘\\ to hide). Filter them with the box on top.
- **Links** between documents open inside mdview, including \`../other.md#section\`,
  links to a folder (which open its README) and wiki links like \`[[Page]]\`, which
  are found by name anywhere in the workspace. Links that point nowhere are shown
  dashed in red.
- **On this page**, on the right, lists the headings and highlights where you are.
- **Search** (⌘K) finds files by name and text across every document.
- **Images** next to the document load from the workspace; click one to see it
  large. Images from other websites are held back by default: click a
  placeholder to load it, or turn them on under **Settings → View → Privacy**.
- **Tasks**: tick a box and the source is updated (download it to keep the change).
- **Next and previous document**: ⌥↓ and ⌥↑.

### Missing images

When a document refers to an image you have not added, mdview shows a dashed
slot with the expected file name. Drop the image on it (or click it) and it is
stored under exactly that name, so the document and any zip you download stay
consistent. You can also drop all the missing images at once on the right half
of the page, or paste an image from the clipboard to fill the first slot.
`,
  },
  {
    id: "edit",
    md: `## Editing

Press **Edit** (⌘E) to open the source next to the preview. The preview follows
the editor as you scroll and updates as you type.

- **Paste or drop an image** into the editor: it is saved in an \`images\` folder
  next to the document and a link is inserted where the cursor is.
- Edited files are marked **edited** until you download them (⌘S for the
  current file, or **Export → All files as zip**).
- Edits are kept in this browser, so closing the tab does not lose them.
`,
  },
  {
    id: "style",
    md: `## Styling

Open **Settings** (the palette button) → **Style**.

1. Pick a **preset**: mdview, GitHub, Academic, Book, Compact or Typewriter.
2. Choose an **element** (page, headings, paragraphs, links, quotes, callouts,
   lists, code, tables, images, math, footnotes, front matter, tags…) and change
   its font, size, weight, colour, background, spacing, borders or alignment.
   The sample shows the result live, and so does your document.
3. **Page** settings include the text width, justification with hyphenation,
   and automatic **heading numbers** (1, 1.1, 1.1.1).

Changes apply on top of the preset; the ↺ button returns a property to it.
**Export** saves your style as a small JSON file and **Import** loads one, so a
look can be reused or shared. The same styles are used for printing and for
HTML exports.
`,
  },
  {
    id: "flavours",
    md: `## Markdown flavours

Dialects disagree: a single \`~\` is strikethrough on GitHub but subscript in
Pandoc, and \`$\` is math in some and a dollar sign in others. Under
**Settings → Syntax** you choose a **flavour**, and can switch any feature on or
off on top of it.

| Flavour | Adds |
|---|---|
| **Everything** (default) | Everything below that does not conflict |
| **GitHub** | Tables, task lists, strikethrough, autolinks, footnotes, alerts, math, Mermaid, emoji |
| **Obsidian** | GitHub plus wiki links and embeds, callouts, tags, \`%%comments%%\`, highlights, line breaks |
| **Pandoc** | Fenced divs, attributes, definition lists, sub/superscript, smart typography, math |
| **MkDocs** | Admonitions, attributes, abbreviations, highlights, insertions, definition lists |
| **CommonMark** | The strict core specification only |

Raw HTML in documents is allowed but always cleaned: scripts, frames, forms and
styles that could cover the page are removed.
`,
  },
];

/** Syntax reference: source and its rendering side by side */
export const REFERENCE: { title: string; where: string; src: string }[] = [
  { title: "Emphasis", where: "All", src: "**bold**, *italic*, ~~struck~~, `code`" },
  { title: "Highlight, insert, sub/superscript", where: "Obsidian, MkDocs, Pandoc", src: "==marked==, ++inserted++, H~2~O, x^2^" },
  { title: "Links", where: "All", src: "[in-page](#shortcuts) · <https://example.org> · https://www.example.org" },
  { title: "Wiki links and embeds", where: "Obsidian", src: "[[Page]] · [[Page#Section|label]]\n\n![[image.png|200]] · ![[Note#Heading]]" },
  { title: "Images", where: "All", src: '![Alt text](/guide-figure.svg "Title")\n\n<img src="/guide-figure.svg" width="240">' },
  { title: "Task list", where: "GitHub", src: "- [x] Done\n- [ ] To do" },
  { title: "Table", where: "GitHub", src: "| Left | Centre | Right |\n|:-----|:------:|------:|\n| a    |   b    |     c |" },
  { title: "Footnotes", where: "GitHub, Pandoc", src: "A claim.[^1] And an inline one.^[Written in place.]\n\n[^1]: The source." },
  { title: "GitHub alert", where: "GitHub", src: "> [!WARNING]\n> Back up first." },
  { title: "Obsidian callout", where: "Obsidian", src: "> [!tip]- Click to open\n> Foldable, with a custom title." },
  { title: "MkDocs admonition", where: "MkDocs", src: '!!! note "Title"\n    Indented by four spaces.' },
  { title: "Fenced div", where: "Pandoc, Docusaurus", src: "::: warning\nA div with a class; callout types render as callouts.\n:::" },
  { title: "Definition list", where: "Pandoc, MkDocs", src: "Term\n: Its definition." },
  { title: "Abbreviation", where: "MkDocs", src: "Written in HTML.\n\n*[HTML]: HyperText Markup Language" },
  { title: "Attributes", where: "Pandoc, MkDocs", src: "## A heading {#custom-id}" },
  { title: "Math", where: "GitHub, Pandoc, Obsidian", src: "Inline $a^2 + b^2 = c^2$ and display:\n\n$$\n\\sum_{k=1}^{n} k = \\frac{n(n+1)}{2}\n$$" },
  { title: "Diagram", where: "GitHub, Obsidian, MkDocs", src: "```mermaid\nsequenceDiagram\n  You->>mdview: drop files\n  mdview-->>You: rendered\n```" },
  { title: "Code with a title", where: "MkDocs, Docusaurus", src: '```js title="hello.js"\nconsole.log("hi");\n```' },
  { title: "Front matter", where: "All", src: "---\ntitle: My page\ntags: [a, b]\n---" },
  { title: "Tags and comments", where: "Obsidian", src: "Filed under #project/alpha %%not shown%%" },
  { title: "Emoji", where: "GitHub", src: ":rocket: :tada: :+1:" },
];

export const SHORTCUTS: [string, string][] = [
  ["⌘K", "Search files and text"],
  ["⌘O", "Open files"],
  ["⌘E", "Edit / preview"],
  ["⌘S", "Download the current file"],
  ["⌘P", "Print or save as PDF"],
  ["⌘\\", "Show or hide the file list"],
  ["⌥↓ / ⌥↑", "Next / previous document"],
  ["Esc", "Close panels and dialogs"],
];

export const GUIDE_END = `## Exporting

| Export | Contents |
|---|---|
| **Print or save as PDF** (⌘P) | The document only, with your styles, page breaks kept out of tables, code and figures, and link addresses printed. Choose "Save as PDF" in the print dialog. |
| **Standalone HTML** | One \`.html\` file with styles, images, math and diagrams embedded. It opens anywhere, offline, with no scripts. |
| **Markdown file** (⌘S) | The current document, with your edits. |
| **All files as zip** | The whole workspace with its folders, including images you added. |

## Workspaces

Everything you open is kept together as a **workspace**: its files, its
edits, and which document you were reading. Opening a folder, a zip or a
link while files are open starts a new workspace, so nothing is replaced
(the sample has a workspace of its own, which opening it again returns to);
**Add to this workspace** (drop on the right half of the page) adds to the
one shown.

- Switch between workspaces, start a new one, rename or delete one from the
  menu on the **workspace name**: after "mdview /" in the header, or at the
  top of the file list. The start page lists them too.
- **Settings** apply to every workspace. To give one workspace settings of
  its own (a preset, a flavour, the file list hidden…), choose
  **Applies to: This workspace** at the top of Settings. Each setting the
  workspace has of its own is marked, with **Use default** to go back.
  The theme (light or dark) is the same everywhere.
- Each tab shows one workspace; two tabs can show different ones.

## Privacy and storage

- Nothing you open is uploaded. Files are read by your browser; the site has
  no server-side code and sets no cookies.
- Visits are counted with Vercel Web Analytics, which is cookieless. Only the
  page address is sent, never file names, links you open or document contents.
- Open files and your settings are remembered **on this device** (in the
  browser's own storage) so they are still there next time.
  **Delete workspace** (click the workspace name, at the top of the file list
  or after "mdview /" in the header, or **Open → Delete workspace**) removes
  a workspace's files; **Undo** brings them back for a few seconds.
- Documents opened from a link are fetched by your browser directly from that
  site. Images from other websites are held back by default; click a
  placeholder to load it, or turn them on under **Settings → View → Privacy**.

## Limits

- Files up to 64 MB each, zips up to 512 MB unpacked.
- From a GitHub repository: the first 400 Markdown files and images, up to 80 MB.
- MDX and Quarto files are shown as Markdown: their components and code cells
  are not run.
`;

/** Questions people ask; shown on the guide and published as FAQPage data */
export const FAQ: [string, string][] = [
  [
    "Are my Markdown files uploaded anywhere?",
    "No. mdview runs entirely in your browser: files are read on your device and never sent to a server. They are remembered in your browser's own storage until you choose Delete workspace.",
  ],
  [
    "Can I open a whole folder or a zip of Markdown files?",
    "Yes. Drop a folder or a .zip anywhere on the page, or use Open → Folder. Links between the documents and relative image paths keep working, and mdview opens the README first.",
  ],
  [
    "Which Markdown flavours does mdview support?",
    "GitHub Flavored Markdown (tables, task lists, alerts, footnotes, math, Mermaid), Obsidian (wiki links, embeds, callouts, tags, comments), Pandoc (fenced divs, attributes, definition lists, sub/superscript), MkDocs (admonitions, abbreviations) and strict CommonMark. Each feature can be switched on or off.",
  ],
  [
    "How do I view a GitHub repository's Markdown?",
    "Choose Open → Link and paste the repository, folder or file address from GitHub, or open mdview.martin-sivak.com/?url= followed by the address. Public repositories only.",
  ],
  [
    "Does mdview render math and diagrams?",
    "Yes. LaTeX math between $ … $ or $$ … $$ (or in ```math blocks, and between \\( … \\) and \\[ … \\] in the flavours that use them) is rendered with KaTeX, and ```mermaid blocks become diagrams.",
  ],
  [
    "What happens when an image is missing?",
    "mdview shows a slot with the file name the document expects. Drop the image on the slot, click it to choose a file, or paste an image, and it is stored under exactly that name.",
  ],
  [
    "How do I convert Markdown to PDF or HTML?",
    "Open the document and choose Export → Print or save as PDF, or Export → Standalone HTML for a single file with styles, images, math and diagrams embedded.",
  ],
  [
    "Can I change how the document looks?",
    "Yes. Settings → Style has presets (GitHub, Academic, Book, Compact, Typewriter) and lets you change the font, size, colour, spacing and borders of every element. Styles can be exported and imported as a file.",
  ],
  [
    "Can I work on several projects at once?",
    "Yes. Each folder, zip or link you open gets its own workspace with its files, edits and settings, kept on your device. Switch, rename or delete workspaces from the menu on the workspace name. Settings can be set for all workspaces or for one.",
  ],
  ["Is mdview free?", "Yes. mdview is free to use, needs no account, and is open source under the MIT licence."],
];
