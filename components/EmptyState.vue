<script setup lang="ts">
import { FAQ } from "~/utils/faq";
import { displayName, formatBytes } from "~/utils/md/registry";

const emit = defineEmits<{ files: []; folder: []; url: []; paste: []; sample: []; tour: []; switch: [id: string] }>();
const ws = useWorkspace();
// the other workspaces kept on this device (this one is empty: it is the page you see)
const others = computed(() => ws.workspaces.value.filter((e) => e.id !== ws.slot.value));
const FEATURES = [
  ["Every major flavour", "GitHub, Obsidian, Pandoc, MkDocs, CommonMark: alerts, callouts, admonitions, wiki links, footnotes, definition lists."],
  ["Folders and zips", "Drop a whole project. Relative links between documents and images just work, and missing images get a slot to drop them into."],
  ["Math and diagrams", "KaTeX for $inline$ and display math, Mermaid for flowcharts, sequences and more, and highlighted code in the common languages."],
  ["Your typography", "Style every element, from headings to table cells, or start from a preset. Export your style and reuse it."],
  [
    "Edit, then take it with you",
    "Fix a typo side by side with the preview, then download the file, the whole folder as a zip, a standalone HTML page or a PDF.",
  ],
  ["Private by design", "Nothing is uploaded. Files are read by your browser and stay on this device, remembered until you choose to forget them."],
];
</script>

<template>
  <div class="mx-auto flex w-full max-w-[1040px] flex-col px-6 py-12 lg:py-20">
    <div class="drop-hero">
      <div class="mx-auto max-w-[620px] text-center">
        <p class="mono text-muted text-[13px]">mdview</p>
        <h1 class="mt-3 text-[clamp(30px,5vw,46px)] leading-[1.08] font-medium tracking-[-0.02em] text-balance">
          A Markdown viewer that reads everything and uploads nothing.
        </h1>
        <p class="text-body mx-auto mt-4 max-w-[520px] text-[16.5px] leading-relaxed text-pretty">
          Drop Markdown files, a folder or a zip anywhere on this page. Images, links between files, math and diagrams render as they should.
        </p>
        <div class="mt-7 flex flex-wrap justify-center gap-2">
          <button type="button" class="btn btn-solid btn-lg" @click="emit('files')"><Icon name="file" />Open files</button>
          <button type="button" class="btn btn-line btn-lg" @click="emit('folder')"><Icon name="folder" />Open folder</button>
          <button type="button" class="btn btn-line btn-lg" @click="emit('url')"><Icon name="link" />Open link</button>
          <button type="button" class="btn btn-line btn-lg" @click="emit('paste')"><Icon name="paste" />Paste</button>
        </div>
        <p class="text-muted mt-5 text-[13.5px]">
          .md, .markdown, .mdx, .qmd and .zip · or
          <button type="button" class="ul text-ink" @click="emit('sample')">open the sample workspace</button>
        </p>
        <p class="text-muted mt-2 text-[13.5px]">
          New here? <button type="button" class="ul text-ink" @click="emit('tour')">Take the one-minute tour</button> or read the
          <a href="/guide" class="ul text-ink">guide</a>.
        </p>
      </div>
    </div>

    <ClientOnly>
      <section v-if="others.length" class="mx-auto mt-12 w-full max-w-[620px]" aria-labelledby="ws-title">
        <h2 id="ws-title" class="text-muted text-[13px]">Your workspaces on this device</h2>
        <ul class="border-line mt-2 divide-y divide-[var(--line)] rounded-[10px] border">
          <li v-for="e in others" :key="e.id">
            <button type="button" class="ws-row" @click="emit('switch', e.id)">
              <Icon name="folder" class="text-muted flex-none" />
              <span class="min-w-0 flex-1 truncate text-left text-[14.5px]">{{ displayName(e) }}</span>
              <span class="text-muted flex-none text-[12.5px]">{{
                e.files ? `${e.files} file${e.files === 1 ? "" : "s"} · ${formatBytes(e.size)}` : "Empty"
              }}</span>
            </button>
          </li>
        </ul>
      </section>
    </ClientOnly>

    <div class="mt-14 grid gap-x-10 gap-y-8 sm:grid-cols-2 lg:grid-cols-3">
      <div v-for="[t, d] in FEATURES" :key="t">
        <h2 class="text-[15px] font-medium">{{ t }}</h2>
        <p class="text-body mt-1.5 text-[14px] leading-relaxed">{{ d }}</p>
      </div>
    </div>

    <section class="mt-16" aria-labelledby="faq-title">
      <h2 id="faq-title" class="text-[19px] font-medium tracking-[-0.01em]">Questions</h2>
      <div class="border-line mt-4 border-t">
        <details v-for="item in FAQ" :key="item.q" class="faq border-line border-b">
          <summary class="flex cursor-pointer items-center justify-between gap-4 py-3.5 text-[15px] font-medium">
            {{ item.q }}<Icon name="chevron" class="faq-chev text-muted flex-none" />
          </summary>
          <p class="text-body max-w-[720px] pb-4 text-[14px] leading-relaxed">{{ item.a }}</p>
        </details>
      </div>
    </section>

    <p class="text-muted mt-16 text-center text-[12.5px]">
      Free and open source (MIT) · no login, no cookies · your files never leave your browser · by
      <a href="https://martin-sivak.com" class="ul">Martin Sivák</a> ·
      <a href="https://github.com/martin-sivak/mdview" class="ul">source</a>
    </p>
  </div>
</template>

<style scoped>
.ws-row {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
}
.ws-row:hover,
.ws-row:focus-visible {
  background: var(--chip);
  outline: none;
}
li:first-child .ws-row {
  border-radius: 10px 10px 0 0;
}
li:last-child .ws-row {
  border-radius: 0 0 10px 10px;
}
li:only-child .ws-row {
  border-radius: 10px;
}
.drop-hero {
  padding: clamp(40px, 7vw, 72px) 24px;
  border: 1.5px dashed var(--line);
  border-radius: 20px;
  background: radial-gradient(120% 90% at 50% 0%, color-mix(in srgb, var(--accent) 6%, transparent), transparent 70%);
}
.faq summary {
  list-style: none;
}
.faq summary::-webkit-details-marker {
  display: none;
}
.faq summary:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
  border-radius: 4px;
}
.faq-chev {
  transition: transform 0.15s;
}
.faq[open] .faq-chev {
  transform: rotate(90deg);
}
</style>
