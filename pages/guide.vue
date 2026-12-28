<script setup lang="ts">
// The guide, written in Markdown and rendered by mdview's own pipeline.
import { computed, nextTick, onMounted, ref } from "vue";
import { renderMarkdown } from "~/utils/md/render";
import { PROFILES } from "~/utils/md/parser";
import { addHeadingAnchors, hydrateCode, hydrateMath, hydrateMermaid } from "~/utils/md/hydrate";
import { FAQ, GUIDE_END, GUIDE_INTRO, GUIDE_SECTIONS, REFERENCE, SHORTCUTS } from "~/utils/md/guide";

const DESC =
  "How to use mdview, the in-browser Markdown viewer: opening files, folders, zips and GitHub links; reading, editing, styling, Markdown flavours with a syntax reference, exporting to PDF and HTML, privacy and keyboard shortcuts.";
const URL_ = "https://mdview.martin-sivak.com/guide";
useHead({
  title: "Guide: how to use mdview · mdview",
  link: [{ rel: "canonical", href: URL_, key: "canonical" }],
  meta: [
    { name: "description", content: DESC, key: "description" },
    { property: "og:title", content: "mdview guide: view, edit and export Markdown in your browser", key: "og:title" },
    { property: "og:description", content: DESC, key: "og:description" },
    { property: "og:url", content: URL_, key: "og:url" },
    { property: "og:type", content: "article", key: "og:type" },
    { name: "twitter:title", content: "mdview guide", key: "twitter:title" },
    { name: "twitter:description", content: DESC, key: "twitter:description" },
  ],
  script: [
    {
      type: "application/ld+json",
      key: "ld-guide",
      innerHTML: JSON.stringify({
        "@context": "https://schema.org",
        "@graph": [
          {
            "@type": "TechArticle",
            headline: "How to use mdview",
            description: DESC,
            url: URL_,
            inLanguage: "en",
            about: { "@id": "https://mdview.martin-sivak.com/#app" },
            author: { "@id": "https://martin-sivak.com/#identity" },
          },
          {
            "@type": "FAQPage",
            mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
          },
          {
            "@type": "BreadcrumbList",
            itemListElement: [
              { "@type": "ListItem", position: 1, name: "mdview", item: "https://mdview.martin-sivak.com/" },
              { "@type": "ListItem", position: 2, name: "Guide", item: URL_ },
            ],
          },
        ],
      }),
    },
  ],
});

const colorMode = useColorMode();
const { css } = useSettings();
useHead({ style: [{ key: "user-styles", innerHTML: () => css.value }] });

const F = PROFILES.everything.features;
const html = (md: string) => renderMarkdown(md, F).html;
const intro = html(GUIDE_INTRO);
const sections = GUIDE_SECTIONS.map((s) => ({ ...s, html: html(s.md) }));
const end = html(GUIDE_END);
const reference = REFERENCE.map((r) => ({ ...r, html: html(r.src) }));

const NAV = [
  ["open", "Opening files"],
  ["read", "Reading"],
  ["edit", "Editing"],
  ["style", "Styling"],
  ["flavours", "Flavours"],
  ["reference", "Syntax reference"],
  ["shortcuts", "Keyboard shortcuts"],
  ["exporting", "Exporting"],
  ["privacy-and-storage", "Privacy"],
  ["faq", "Questions"],
] as const;

const root = ref<HTMLElement | null>(null);
const dark = computed(() => colorMode.value === "dark");
onMounted(async () => {
  await nextTick();
  const el = root.value;
  if (!el) return;
  // images in the reference examples do not exist: show their alt text quietly
  el.querySelectorAll<HTMLImageElement>(".ref-out img").forEach((img) => {
    const s = document.createElement("span");
    s.className = "img-missing";
    s.style.cursor = "default";
    s.innerHTML = '<span class="img-missing-icon"></span><span class="img-missing-text"><strong></strong><span>image</span></span>';
    s.querySelector("strong")!.textContent = img.alt || "Image";
    img.replaceWith(s);
  });
  el.querySelectorAll<HTMLAnchorElement>(".ref-out a, .ref-out [data-wikiembed-note]").forEach((a) => a.addEventListener("click", (e) => e.preventDefault()));
  addHeadingAnchors(el);
  await hydrateCode(el);
  await hydrateMath(el);
  await hydrateMermaid(el, dark.value);
  if (location.hash) {
    let id = location.hash.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {
      // a malformed escape in a hand-typed address: use it as written
    }
    document.getElementById(id)?.scrollIntoView();
  }
});
</script>

<template>
  <div class="min-h-dvh">
    <header class="border-line bg-bg sticky top-0 z-30 flex h-[52px] items-center gap-2 border-b px-3 sm:px-5">
      <a href="/" class="mono text-[14px] font-medium">mdview</a>
      <span class="text-muted" aria-hidden="true">/</span>
      <span class="text-[13.5px]">Guide</span>
      <a href="/" class="btn btn-solid ml-auto">Open mdview</a>
    </header>

    <div class="mx-auto flex max-w-[1180px] gap-12 px-5 pt-12 pb-32 sm:px-10">
      <nav class="sticky top-[84px] hidden h-fit w-[190px] flex-none lg:block" aria-label="Guide sections">
        <p class="pane-title mb-3">Contents</p>
        <a v-for="[id, label] in NAV" :key="id" :href="`#${id}`" class="text-muted hover:text-ink block py-1 text-[13.5px]">{{ label }}</a>
      </nav>

      <article ref="root" class="md-doc min-w-0 flex-1" :class="{ dark }">
        <div v-html="intro" />
        <div class="guide-tour not-prose">
          <p>
            <strong>Prefer to be shown?</strong> Open mdview and choose <em>Help → Quick tour</em>, or
            <a href="/?tour=1">start the tour with the sample workspace</a>.
          </p>
        </div>
        <section v-for="s in sections" :id="s.id" :key="s.id" v-html="s.html" />

        <section id="reference">
          <h2>Syntax reference</h2>
          <p>Each example shows the source and how mdview renders it with the default <em>Everything</em> flavour.</p>
          <div v-for="r in reference" :key="r.title" class="ref">
            <div class="ref-head">
              <strong>{{ r.title }}</strong>
              <span>{{ r.where }}</span>
            </div>
            <div class="ref-body">
              <pre class="ref-src"><code>{{ r.src }}</code></pre>
              <div class="ref-out" v-html="r.html" />
            </div>
          </div>
        </section>

        <section id="shortcuts">
          <h2>Keyboard shortcuts</h2>
          <p>On Windows and Linux, use Ctrl for ⌘ and Alt for ⌥.</p>
          <div class="table-wrap">
            <table>
              <tbody>
                <tr v-for="[k, d] in SHORTCUTS" :key="k">
                  <td>
                    <kbd>{{ k }}</kbd>
                  </td>
                  <td>{{ d }}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        <div v-html="end" />

        <section id="faq">
          <h2>Questions</h2>
          <template v-for="[q, a] in FAQ" :key="q">
            <h3>{{ q }}</h3>
            <p>{{ a }}</p>
          </template>
        </section>
      </article>
    </div>
  </div>
</template>

<style scoped>
.md-doc {
  max-width: 48rem;
  margin-inline: 0;
}
.guide-tour {
  margin: 0 0 2em;
  padding: 0.8em 1em;
  border: 1px solid var(--md-line);
  border-radius: 10px;
  background: color-mix(in srgb, var(--md-accent) 6%, transparent);
}
.guide-tour p {
  margin: 0;
}
.ref {
  margin: 0 0 1.2em;
  border: 1px solid var(--md-line);
  border-radius: 10px;
  overflow: hidden;
}
.ref-head {
  display: flex;
  justify-content: space-between;
  gap: 1em;
  padding: 0.5em 0.9em;
  font-size: 0.85em;
  border-bottom: 1px solid var(--md-line);
  background: var(--md-code-bg);
}
.ref-head span {
  color: var(--md-muted);
}
.ref-body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
}
@media (max-width: 720px) {
  .ref-body {
    grid-template-columns: minmax(0, 1fr);
  }
}
.ref-src {
  margin: 0;
  padding: 0.8em 0.9em;
  font-size: 0.82em;
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  border-right: 1px solid var(--md-line);
  background: transparent;
}
.ref-src code {
  font-size: 1em;
}
.ref-out {
  padding: 0.8em 0.9em;
  font-size: 0.92em;
  min-width: 0;
}
.ref-out :deep(> :last-child) {
  margin-bottom: 0;
}
section {
  scroll-margin-top: 72px;
}
</style>
