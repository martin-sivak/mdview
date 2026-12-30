// @vitest-environment jsdom
// Global settings, and settings a workspace has of its own on top of them.
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { effectiveSettings, initialSlot, readRegistry, sanitizeOverride, upsertEntry } from "../../utils/md/registry";
import { DEFAULTS } from "../../utils/md/settings";

async function load() {
  vi.resetModules();
  const reg = await import("../../composables/useRegistry");
  const { useSettings } = await import("../../composables/useSettings");
  return { reg, s: useSettings() };
}
const own = (id: string) => readRegistry().find((e) => e.id === id)?.settings ?? {};

afterEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe("settings for all workspaces and for one", () => {
  it("a change for all workspaces applies in each", async () => {
    upsertEntry("main", { name: "a" });
    upsertEntry("b", { name: "b" });
    const { reg, s } = await load();
    s.panel.showOutline = false;
    expect(s.settings.showOutline).toBe(false);
    reg.activeSlot.value = "b";
    await nextTick();
    expect(s.settings.showOutline).toBe(false);
    expect(JSON.parse(localStorage.getItem("mdview.settings.v1")!).showOutline).toBe(false);
  });

  it("a change for this workspace stays in it, and back to the global value it is no longer its own", async () => {
    upsertEntry("main", { name: "a" });
    upsertEntry("b", { name: "b" });
    const { reg, s } = await load();
    s.scope.value = "workspace";
    await nextTick();
    s.panel.preset = "github";
    expect(s.settings.preset).toBe("github");
    expect(own("main")).toMatchObject({ preset: "github", styles: {} });
    expect(s.isOwn("styles")).toBe(true);
    reg.activeSlot.value = "b";
    await nextTick();
    expect(s.settings.preset).toBe(DEFAULTS.preset);
    // the panel shows the global settings there (b has none of its own)
    expect(s.scope.value).toBe("global");
    reg.activeSlot.value = "main";
    await nextTick();
    expect(s.scope.value).toBe("workspace");
    expect(s.settings.preset).toBe("github");
    s.panel.preset = DEFAULTS.preset;
    expect(own("main")).toEqual({});
  });

  it("the global settings still reach a setting the workspace does not have of its own", async () => {
    upsertEntry("main", { name: "a", settings: { showTree: false } });
    const { s } = await load();
    expect(s.settings.showTree).toBe(false);
    s.scope.value = "global";
    await nextTick();
    s.panel.syncScroll = false;
    s.panel.showTree = true;
    // its own value wins over the global one
    expect(s.settings.showTree).toBe(false);
    expect(s.settings.syncScroll).toBe(false);
    s.useGlobal("showTree");
    expect(s.settings.showTree).toBe(true);
  });

  it("a toggle in the app changes the workspace's own value when it has one, else the global one", async () => {
    upsertEntry("main", { name: "a", settings: { showOutline: true } });
    const { s } = await load();
    s.settings.showOutline = false;
    s.settings.showTree = false;
    expect(own("main")).toEqual({ showOutline: false });
    expect(JSON.parse(localStorage.getItem("mdview.settings.v1")!)).toMatchObject({ showTree: false, showOutline: true });
  });

  it("settings of its own apply on the first read, before anything renders", async () => {
    upsertEntry("w1", { name: "a", settings: { preset: "github", styles: {} } });
    sessionStorage.setItem("mdview.active.v1", "w1");
    const { s } = await load();
    expect(s.settings.preset).toBe("github");
  });
});

describe("the workspace list", () => {
  it("keeps only whole, well-formed groups of settings", () => {
    expect(sanitizeOverride({ preset: "github" })).toEqual({});
    expect(sanitizeOverride({ preset: "github", styles: null })).toEqual({});
    expect(sanitizeOverride({ showTree: "yes", syncScroll: false })).toEqual({ syncScroll: false });
    expect(sanitizeOverride({ profile: "nope", featureOverrides: {} })).toEqual({});
    expect(sanitizeOverride({ profile: "gfm", featureOverrides: { math: true, bogus: 1 } })).toEqual({ profile: "gfm", featureOverrides: { math: true } });
    expect(effectiveSettings(DEFAULTS, { showTree: false }).showTree).toBe(false);
  });

  it("survives a damaged list and ignores bad ids", () => {
    localStorage.setItem("mdview.workspaces.v1", "{not json");
    expect(readRegistry()).toEqual([]);
    localStorage.setItem("mdview.workspaces.v1", JSON.stringify([{ id: "../x" }, { id: "ok", used: 2 }, { id: "ok" }, null]));
    expect(readRegistry().map((e) => e.id)).toEqual(["ok"]);
  });

  it("a new tab starts on the workspace used last, a reload on its own", () => {
    upsertEntry("aa", { used: 1 });
    upsertEntry("bb", { used: 2 });
    expect(initialSlot()).toBe("bb");
    localStorage.setItem("mdview.lastActive.v1", "aa");
    expect(initialSlot()).toBe("aa");
    // deleted since: the most recent one instead
    localStorage.setItem("mdview.lastActive.v1", "gone");
    expect(initialSlot()).toBe("bb");
    sessionStorage.setItem("mdview.active.v1", "fresh1");
    expect(initialSlot()).toBe("fresh1");
    localStorage.clear();
    sessionStorage.clear();
    expect(initialSlot()).toBe("main");
  });
});
