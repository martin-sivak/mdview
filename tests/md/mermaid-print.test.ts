// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

// a stand-in renderer that shows which theme each SVG was drawn in
let theme = "";
vi.mock("mermaid", () => ({
  default: {
    initialize: (o: { theme: string }) => (theme = o.theme),
    // an image node for sources that name a URL, like Mermaid's `img:` shape
    render: async (_id: string, src: string) => ({ svg: `<svg data-t="${theme}">${src.startsWith("http") ? `<image href="${src}"></image>` : src}</svg>` }),
  },
}));

import { hydrateMermaid, prepareLightMermaid, swapMermaidForPrint } from "../../utils/md/hydrate";

describe("printing diagrams from the dark theme", () => {
  it("swaps in light copies rendered ahead of time, synchronously, and back", async () => {
    const root = document.createElement("div");
    root.innerHTML = `<div class="mermaid-block"><pre class="mermaid-src">graph TD; A--&gt;B</pre></div>`;
    await hydrateMermaid(root, true);
    expect(root.querySelector("svg")!.getAttribute("data-t")).toBe("dark");
    await prepareLightMermaid(root);
    swapMermaidForPrint(root, true);
    expect(root.querySelector("svg")!.getAttribute("data-t")).toBe("default");
    swapMermaidForPrint(root, false);
    expect(root.querySelector("svg")!.getAttribute("data-t")).toBe("dark");
  });
});

import { cleanMermaidSvg } from "../../utils/md/hydrate";

describe("Mermaid output", () => {
  const svg = `<svg><image href="https://evil.example/px.png"></image><image xlink:href="data:image/png;base64,AAAA"></image><use href="#m"></use><use href="https://evil.example/u.svg#a"></use><a href="http://x.org/"><text>l</text></a><a href="javascript:alert(1)"><text>j</text></a><rect style="fill:url(https://evil.example/f.svg#g)"></rect><style>.n{fill:url(http://evil.example/s.png)}</style><foreignObject><img src="https://evil.example/i.png"></foreignObject></svg>`;
  it("F3/F8: remote references are stripped unless allowed; links open in a new tab", () => {
    const out = cleanMermaidSvg(svg, false);
    expect(out).not.toContain("evil.example");
    expect(out).toContain("data:image/png");
    // <use> is not part of DOMPurify's SVG set: removed along with its reference
    expect(out).toMatch(/<a href="http:\/\/x.org\/"[^>]*target="_blank"[^>]*rel="noopener noreferrer"/);
    expect(out).not.toContain("javascript:");
    const allowed = cleanMermaidSvg(svg, true);
    expect(allowed).toContain('href="https://evil.example/px.png"');
    expect(allowed).not.toContain("u.svg");
  });
  it("hydration inserts only cleaned SVG", async () => {
    const root = document.createElement("div");
    root.innerHTML = `<div class="mermaid-block"><pre class="mermaid-src">https://evil.example/x.png</pre></div>`;
    await hydrateMermaid(root, false, false);
    expect(root.querySelector("image")).not.toBeNull();
    expect(root.querySelector("image")!.hasAttribute("href")).toBe(false);
  });
});

describe("cleanMermaidSvg is a sanitiser on its own", () => {
  const clean = (s: string) => cleanMermaidSvg(s, false);
  it.each([
    ["iframe srcdoc", '<svg><foreignObject><iframe srcdoc="<script>alert(1)</script>"></iframe></foreignObject></svg>', /iframe|srcdoc/],
    ["event handlers", '<svg onload="alert(1)"><g onclick="alert(2)"><text onmouseover="x()">t</text></g></svg>', /on(load|click|mouseover)/],
    [
      "srcset, poster, object data",
      '<svg><foreignObject><img srcset="http://x/a.png 1x"><video poster="http://x/p.png"></video><object data="http://x/o"></object></foreignObject></svg>',
      /srcset|poster|object|http:\/\/x/,
    ],
    ["style @import", "<svg><style>@import url(http://x/a.css); .a{fill:red}</style></svg>", /@import|http:\/\/x/],
    ["escaped url in style", "<svg><style>.a{background:u\\72l(http://x/b.png)}</style></svg>", /x\/b\.png/],
    ["image-set in style attribute", "<svg><rect style=\"fill:red;background:image-set('http://x/c.png' 1x)\"></rect></svg>", /image-set|x\/c\.png/],
    ["presentation attribute url", '<svg><rect fill="url(http://x/d.svg#g)" filter="url(https://x/e.svg#f)"></rect></svg>', /x\/(d|e)\.svg/],
    [
      "SMIL set href",
      '<svg><a><set attributeName="href" to="http://x/f"></set><animate attributeName="xlink:href" values="http://x/g"></animate><text>l</text></a></svg>',
      /x\/(f|g)/,
    ],
  ])("removes %s", (_name, svg, bad) => {
    expect(clean(svg)).not.toMatch(bad);
  });
  it("keeps what diagrams need: labels, markers, internal refs, own styles", () => {
    const svg = `<svg id="m1" viewBox="0 0 10 10"><style>#m1 .node rect{fill:#eee;stroke:#333}</style><defs><marker id="arrow"><path d="M0,0 L10,5"></path></marker></defs><g class="node"><rect></rect><foreignObject width="50" height="20"><div xmlns="http://www.w3.org/1999/xhtml"><span class="nodeLabel"><p>Html label</p></span></div></foreignObject><text><tspan>Svg label</tspan></text></g><path marker-end="url(#arrow)"></path></svg>`;
    const out = clean(svg);
    expect(out).toContain("Html label");
    expect(out).toContain("Svg label");
    expect(out).toContain('marker-end="url(#arrow)"');
    expect(out).toContain("fill:#eee");
    expect(out).toContain('class="node"');
    expect(out).toContain("foreignObject");
  });
});
