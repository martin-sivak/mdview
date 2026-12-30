// The landing page's questions and answers. One list feeds both the visible
// FAQ (EmptyState.vue) and its FAQPage structured data (pages/index.vue), so
// the two cannot drift apart. Plain text only: it is rendered as text.
// Keep the answers true to the code (the limits are LIMITS and
// LOCAL_ZIP_LIMITS in utils/md/vfs.ts) and to the guide's longer FAQ and
// Limits section (utils/md/guide.ts), which is published on /guide.

export const FAQ: readonly { q: string; a: string }[] = [
  {
    q: "Are my files uploaded anywhere?",
    a: "No. Your browser reads the files and renders them on your device; there is no server that receives them. The code is open source, so you can check. Page views are counted with cookieless Vercel Web Analytics, which never sees file names or contents.",
  },
  {
    q: "Where are my files kept, and how do I remove them?",
    a: "In your browser's storage on this device, so they are still there when you come back. To remove them, click the workspace name (at the top of the file list, or after “mdview /” in the header) and choose Delete workspace. Clearing this site's data in your browser removes them too. Nothing is kept anywhere else.",
  },
  {
    q: "Can I keep several projects open?",
    a: "Yes. Each folder, zip or link you open gets a workspace of its own, with its files, edits and settings, all kept on this device. Switch between them, rename or delete them from the menu on the workspace name. Settings apply to every workspace unless you set some for one workspace only, under Settings → Applies to.",
  },
  {
    q: "Which kinds of Markdown does it read?",
    a: "CommonMark and GitHub Flavored Markdown, plus the extensions of Obsidian (callouts, wiki links, embeds), Pandoc and MkDocs (admonitions, attributes), with KaTeX math and Mermaid diagrams. Under Syntax in the settings you can pick a flavour or switch each extension on or off.",
  },
  {
    q: "Can I open a whole folder, a zip or a GitHub repository?",
    a: "Yes. Drop a folder or a zip, or open a link to a Markdown file or a GitHub repository. Links between documents and relative images work as they do in the original folder.",
  },
  {
    q: "How large a file can it open?",
    a: "Files up to 64 MB each, and zips up to 512 MB unpacked, with up to 10,000 entries and each document inside up to 20 MB. A very long document takes a moment to render.",
  },
  {
    q: "Can I edit a document and export it?",
    a: "Yes. Edit opens an editor beside a live preview. You can download a document as Markdown, the whole folder as a zip, or the rendered page as a standalone HTML file or a PDF.",
  },
  {
    q: "Does it work offline?",
    a: "Not yet. It needs a connection to load, and math, diagrams and code highlighting are fetched the first time a document uses them. Your files themselves never need the network.",
  },
  {
    q: "Is it free?",
    a: "Yes. mdview is free and open source under the MIT licence, with no account and no cookies. The source is on GitHub.",
  },
];
