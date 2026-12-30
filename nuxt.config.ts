// mdview: a client-only Markdown viewer. The app is a prerendered shell; every
// file is read, parsed and rendered in the visitor's browser. No cookies and no
// server-side code; page views are counted by Vercel Web Analytics (app.vue).
import tailwindcss from "@tailwindcss/vite";

const SITE = "https://mdview.martin-sivak.com";
const DESCRIPTION =
  "Free Markdown viewer that runs in your browser. Open .md files, folders, zips or GitHub links; GitHub, Obsidian, Pandoc and MkDocs syntax, math, Mermaid diagrams, images, custom styles, PDF and HTML export. Nothing is uploaded.";

// Structured data for search engines and AI answer engines
const JSON_LD = {
  "@context": "https://schema.org",
  "@graph": [
    {
      "@type": "WebApplication",
      "@id": SITE + "/#app",
      name: "mdview",
      url: SITE + "/",
      description: DESCRIPTION,
      applicationCategory: "UtilitiesApplication",
      applicationSubCategory: "Markdown viewer",
      operatingSystem: "Any (runs in a web browser)",
      browserRequirements: "Requires JavaScript and a current browser",
      isAccessibleForFree: true,
      offers: { "@type": "Offer", price: "0", priceCurrency: "EUR" },
      license: "https://opensource.org/licenses/MIT",
      codeRepository: "https://github.com/martin-sivak/mdview",
      featureList: [
        "Open single Markdown files, multiple files, folders and zip archives",
        "Open Markdown from a link, a GitHub file or a whole GitHub repository",
        "GitHub Flavored Markdown, Obsidian, Pandoc, MkDocs and CommonMark syntax",
        "GitHub alerts, Obsidian callouts, MkDocs admonitions, wiki links and embeds",
        "KaTeX math, Mermaid diagrams and syntax-highlighted code",
        "Relative images and links between files; slots to drop in missing images",
        "Customisable style for every element, with presets",
        "Side-by-side editing with live preview",
        "Several local workspaces, each with its own files, edits and settings",
        "Export to PDF, standalone HTML, Markdown or zip",
        "Runs entirely in the browser; files are never uploaded",
      ],
      author: { "@id": "https://martin-sivak.com/#identity" },
    },
    // the same identity martin-sivak.com publishes, so engines join the two
    {
      "@type": "Person",
      "@id": "https://martin-sivak.com/#identity",
      name: "Martin Sivák",
      url: "https://martin-sivak.com",
    },
  ],
};

export default defineNuxtConfig({
  compatibilityDate: "2024-11-01",
  devtools: { enabled: false },
  css: ["~/assets/css/main.css"],
  modules: ["@nuxtjs/color-mode", "@nuxt/fonts"],
  app: {
    head: {
      htmlAttrs: { lang: "en" },
      title: "mdview: Markdown viewer in your browser",
      meta: [
        { name: "description", content: DESCRIPTION },
        { name: "author", content: "Martin Sivák" },
        // documents must not tell the sites they link to (or load from) where they were read
        { name: "referrer", content: "no-referrer" },
        { name: "theme-color", content: "#f6f6f2", media: "(prefers-color-scheme: light)" },
        { name: "theme-color", content: "#0d0f10", media: "(prefers-color-scheme: dark)" },
        { property: "og:type", content: "website" },
        { property: "og:site_name", content: "mdview" },
        { property: "og:title", content: "mdview: Markdown viewer in your browser" },
        { property: "og:description", content: DESCRIPTION },
        { property: "og:url", content: SITE + "/" },
        { property: "og:image", content: SITE + "/og.png" },
        { property: "og:image:width", content: "1200" },
        { property: "og:image:height", content: "630" },
        { property: "og:image:alt", content: "mdview: a Markdown viewer that reads everything and uploads nothing" },
        { name: "twitter:card", content: "summary_large_image" },
        { name: "twitter:title", content: "mdview: Markdown viewer in your browser" },
        { name: "twitter:description", content: DESCRIPTION },
        { name: "twitter:image", content: SITE + "/og.png" },
      ],
      script: [{ type: "application/ld+json", innerHTML: JSON.stringify(JSON_LD) }],
      link: [
        { rel: "icon", href: "/favicon.ico", sizes: "32x32" },
        { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
        { rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
        { rel: "canonical", href: "https://mdview.martin-sivak.com/" },
      ],
    },
  },
  colorMode: {
    classSuffix: "",
    preference: "system",
    fallback: "light",
    storage: "localStorage",
  },
  fonts: {
    families: [
      { name: "Geist", provider: "google", weights: [400, 500, 600], subsets: ["latin", "latin-ext"], preload: true },
      { name: "Geist Mono", provider: "google", weights: [400], subsets: ["latin", "latin-ext"] },
      { name: "Newsreader", provider: "google", weights: [400, 600], styles: ["normal", "italic"], subsets: ["latin", "latin-ext"] },
    ],
  },
  // The landing page and the guide are prerendered to real HTML (crawlers and
  // AI answer engines that do not run JavaScript see the content); the viewer
  // itself only runs in the browser.
  nitro: { prerender: { routes: ["/", "/guide"], crawlLinks: false } },
  vite: { plugins: [tailwindcss()] },
});
