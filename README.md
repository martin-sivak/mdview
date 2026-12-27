# mdview

A Markdown viewer that runs entirely in the browser: **https://mdview.martin-sivak.com**

Open single files, many files, whole folders, zips, or a GitHub link. Nothing is uploaded; files stay on your device.

- GitHub Flavored Markdown, Obsidian, Pandoc, MkDocs and CommonMark syntax, each feature switchable
- Alerts, callouts, admonitions, wiki links and embeds, footnotes, definition lists
- KaTeX math, Mermaid diagrams, highlighted code
- Relative images and links between files; a drop slot for each missing image
- Your own style for every element, with presets
- Side-by-side editing with live preview
- Export to PDF, standalone HTML, Markdown or zip

The [guide](https://mdview.martin-sivak.com/guide) explains everything, with a syntax reference and keyboard shortcuts.

## Develop

Requires Node 22.12 or newer.

```bash
npm install
npm run dev        # http://localhost:3000
npm test           # parser, sanitiser and link-resolution tests
npm run generate   # static site in .output/public (runs the tests first)
```

Nuxt 3 and Vue; markdown-it with plugins; DOMPurify; KaTeX, Mermaid, highlight.js and CodeMirror load only when a document needs them. The landing page and guide are prerendered; the viewer runs on the client.

## Licence

MIT © Martin Sivák
