// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../../utils/md/render";
import { PROFILES } from "../../utils/md/parser";
import { findByName, resolveLinks, type LinkContext } from "../../utils/md/links";

const PATHS = [
  "README.md",
  "docs/guide.md",
  "docs/img/a b.png",
  "docs/Other Page.md",
  "notes/Other Page.md",
  "assets/pic.png",
  "files/data.csv",
  "sub/index.md",
];

function setup(src: string, path = "docs/guide.md", extra: Partial<LinkContext> = {}) {
  const root = document.createElement("div");
  root.innerHTML = renderMarkdown(src, PROFILES.everything.features).html;
  const ctx: LinkContext = {
    path,
    paths: PATHS,
    has: (p) => PATHS.includes(p),
    urlFor: (p) => `blob:test/${p}`,
    remoteImages: true,
    ...extra,
  };
  return { root, report: resolveLinks(root, ctx) };
}

describe("links and images", () => {
  it("resolves relative images, including encoded names", () => {
    const { root } = setup("![a](img/a%20b.png) ![b](<img/a b.png>) ![c](../assets/pic.png)");
    const srcs = Array.from(root.querySelectorAll("img")).map((i) => i.getAttribute("src"));
    expect(srcs).toEqual(["blob:test/docs/img/a b.png", "blob:test/docs/img/a b.png", "blob:test/assets/pic.png"]);
  });
  it("turns a missing image into a drop slot naming the expected path", () => {
    const { root, report } = setup("![Chart](img/chart.png)");
    const slot = root.querySelector(".img-missing")!;
    expect(slot.getAttribute("data-missing")).toBe("docs/img/chart.png");
    expect(slot.textContent).toContain("Chart");
    expect(report.missingImages).toEqual(["docs/img/chart.png"]);
  });
  it("holds back remote images when asked", () => {
    const { root, report } = setup("![x](https://example.org/x.png)", "docs/guide.md", { remoteImages: false });
    expect(root.querySelector("img")).toBeNull();
    expect(root.querySelector(".img-remote")!.getAttribute("data-remote-src")).toBe("https://example.org/x.png");
    expect(report.remoteBlocked).toBe(1);
  });
  it("links to Markdown navigate inside the app; others download; missing ones are marked", () => {
    const { root, report } = setup("[r](../README.md#install) [s](../sub/) [d](../files/data.csv) [x](nope.md) [w](https://x.org)");
    const a = root.querySelectorAll("a");
    expect(a[0]!.getAttribute("data-internal")).toBe("README.md");
    expect(a[0]!.getAttribute("data-hash")).toBe("install");
    expect(a[1]!.getAttribute("data-internal")).toBe("sub/index.md");
    expect(a[2]!.getAttribute("data-download")).toBe("files/data.csv");
    expect(a[2]!.getAttribute("href")).toBe("#");
    expect(a[3]!.classList.contains("broken")).toBe(true);
    expect(a[4]!.getAttribute("target")).toBe("_blank");
    expect(a[4]!.getAttribute("rel")).toBe("noopener noreferrer");
    expect(report.brokenLinks).toEqual(["docs/nope.md"]);
  });
  it("wiki links and embeds resolve by name, preferring the same folder", () => {
    const { root } = setup("[[Other Page#Setup]] [[README]] [[Ghost]] ![[pic.png|200]]");
    const a = root.querySelectorAll("a");
    expect(a[0]!.getAttribute("data-internal")).toBe("docs/Other Page.md");
    expect(a[0]!.getAttribute("data-hash")).toBe("Setup");
    expect(a[1]!.getAttribute("data-internal")).toBe("README.md");
    expect(a[2]!.classList.contains("broken")).toBe(true);
    expect(root.querySelector("img")!.getAttribute("src")).toBe("blob:test/assets/pic.png");
  });
  it("findByName handles paths, extensions and folders", () => {
    expect(findByName("notes/Other Page", "README.md", PATHS, false)).toBe("notes/Other Page.md");
    expect(findByName("other page", "README.md", PATHS, false)).toBe("docs/Other Page.md");
    expect(findByName("guide.md", "README.md", PATHS, false)).toBe("docs/guide.md");
    expect(findByName("a b.png", "README.md", PATHS, true)).toBe("docs/img/a b.png");
  });
  it("documents opened from a URL resolve the rest against that URL", () => {
    const { root } = setup("![i](img/remote.png) [next](next.md)", "guide.md", {
      baseUrl: "https://raw.example.org/repo/main/docs/guide.md",
      paths: [],
      has: () => false,
    });
    expect(root.querySelector("img")!.getAttribute("src")).toBe("https://raw.example.org/repo/main/docs/img/remote.png");
    expect(root.querySelector("a")!.getAttribute("data-remote-md")).toBe("https://raw.example.org/repo/main/docs/next.md");
  });
});
