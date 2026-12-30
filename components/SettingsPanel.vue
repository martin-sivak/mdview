<script setup lang="ts">
// Style, syntax and view settings in one side panel.
import { computed, nextTick, ref, watch } from "vue";
import { ELEMENTS, FONTS, PRESETS, PROPS, parseStyleFile, presetById, safeValue, styleFile, type Prop } from "~/utils/md/styles";
import { FEATURES, PROFILES, type Feature, type ProfileId } from "~/utils/md/parser";
import { renderMarkdown } from "~/utils/md/render";

const props = defineProps<{ tab: "style" | "syntax" | "view" }>();
const emit = defineEmits<{ close: []; tab: [t: "style" | "syntax" | "view"]; toast: [msg: string] }>();

// `settings` here is what the panel edits: the global settings, or this workspace's own (see useSettings)
const { panel: settings, panelFeatures: features, panelStyles: mergedStyles, scope, ownCount, useGlobalAll } = useSettings();
const ws = useWorkspace();
// a choice to make only once there is more than one workspace (or this one has settings of its own)
const showScope = computed(() => ws.workspaces.value.length > 1 || ownCount.value > 0 || scope.value === "workspace");
const colorMode = useColorMode();

// ----------------------------------------------------------------- tabs ---
// A tablist: one tab in the Tab order, arrows/Home/End move between them
// (activating as they go, the sections are cheap to switch)
const TABS = ["style", "syntax", "view"] as const;
const uid = useId();
function onTabKey(e: KeyboardEvent) {
  const i = TABS.indexOf(props.tab);
  const next =
    e.key === "ArrowRight"
      ? (i + 1) % TABS.length
      : e.key === "ArrowLeft"
        ? (i + TABS.length - 1) % TABS.length
        : e.key === "Home"
          ? 0
          : e.key === "End"
            ? TABS.length - 1
            : -1;
  if (next < 0) return;
  e.preventDefault();
  emit("tab", TABS[next]!);
  nextTick(() => document.getElementById(`${uid}-tab-${TABS[next]}`)?.focus());
}

// ---------------------------------------------------------------- style ---
const selected = ref("document");
const element = computed(() => ELEMENTS.find((e) => e.id === selected.value)!);
const groups = computed(() => {
  const out: Record<string, typeof ELEMENTS> = {};
  for (const e of ELEMENTS) (out[e.group] ??= []).push(e);
  return out;
});
const overridden = (id: string) => Object.values(settings.styles[id] ?? {}).some(Boolean);

function value(prop: Prop): string {
  return settings.styles[selected.value]?.[prop] ?? "";
}
function presetValue(prop: Prop): string {
  return presetById(settings.preset).styles[selected.value]?.[prop] ?? "";
}
// A value the stylesheet would drop (see safeValue) is not stored silently:
// the field says why, and keeps what was there before.
const invalid = ref<Partial<Record<Prop, string>>>({});
watch(selected, () => (invalid.value = {}));
function setValue(prop: Prop, v: string) {
  const id = selected.value;
  if (v && safeValue(v) === null) {
    invalid.value = {
      ...invalid.value,
      [prop]:
        v.length > 200
          ? "Too long (200 characters at most)"
          : "Not allowed here: use plain CSS values such as 1.2em, #333 or var(--x), without ; { } \\ url() or links",
    };
    return;
  }
  if (invalid.value[prop]) {
    const rest = { ...invalid.value };
    delete rest[prop];
    invalid.value = rest;
  }
  const cur = { ...(settings.styles[id] ?? {}) };
  if (v) cur[prop] = v;
  else delete cur[prop];
  settings.styles = { ...settings.styles, [id]: cur };
}
function resetElement() {
  const s = { ...settings.styles };
  delete s[selected.value];
  settings.styles = s;
}
function resetAll() {
  settings.styles = {};
  emit("toast", "Style overrides cleared");
}
const effective = (prop: Prop) => mergedStyles.value[selected.value]?.[prop] ?? "";
const fontIsCustom = (v: string) => !!v && !FONTS.some((f) => f.value === v);
const hex = (v: string) => (/^#[0-9a-f]{6}$/i.test(v) ? v : /^#[0-9a-f]{3}$/i.test(v) ? "#" + v.slice(1).replace(/./g, "$&$&") : "#888888");

const sampleHtml = computed(() => {
  const src = element.value.sample || "Front matter is shown above the document as a table.";
  return renderMarkdown(
    src.replace(
      "(sample:image)",
      "(data:image/svg+xml;charset=utf-8,%3Csvg xmlns='http://www.w3.org/2000/svg' width='320' height='120'%3E%3Crect width='320' height='120' fill='%230a6e55' opacity='.15'/%3E%3Ccircle cx='60' cy='60' r='30' fill='%230a6e55' opacity='.5'/%3E%3C/svg%3E)",
    ),
    features.value,
  ).html;
});

function exportStyles() {
  const blob = new Blob([styleFile(settings.preset, settings.styles)], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "mdview-styles.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}
function importStyles() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = "application/json,.json";
  input.onchange = async () => {
    const f = input.files?.[0];
    if (!f) return;
    try {
      const { preset, overrides } = parseStyleFile(await f.text());
      settings.preset = preset;
      settings.styles = overrides;
      emit("toast", "Styles imported");
    } catch (e) {
      emit("toast", (e as Error).message || "That file could not be read");
    }
  };
  input.click();
}

// --------------------------------------------------------------- syntax ---
const profileIds = Object.keys(PROFILES) as ProfileId[];
const featureIds = Object.keys(FEATURES) as Feature[];
function setFeature(f: Feature, on: boolean) {
  const base = PROFILES[settings.profile].features[f];
  const o = { ...settings.featureOverrides };
  if (on === base) delete o[f];
  else o[f] = on;
  settings.featureOverrides = o;
}
function pickProfile(id: ProfileId) {
  settings.profile = id;
  settings.featureOverrides = {};
}
const changedFeatures = computed(() => Object.keys(settings.featureOverrides).length);
</script>

<template>
  <aside class="pane border-line flex h-full w-full flex-col border-l" aria-label="Settings">
    <div class="border-line flex items-center gap-1 border-b px-3 py-2">
      <div role="tablist" aria-label="Settings sections" class="flex gap-1" @keydown="onTabKey">
        <button
          v-for="t in TABS"
          :id="`${uid}-tab-${t}`"
          :key="t"
          type="button"
          role="tab"
          class="btn"
          :class="{ on: props.tab === t }"
          :aria-selected="props.tab === t"
          :aria-controls="`${uid}-panel`"
          :tabindex="props.tab === t ? 0 : -1"
          @click="emit('tab', t)"
        >
          {{ t === "style" ? "Style" : t === "syntax" ? "Syntax" : "View" }}
        </button>
      </div>
      <button type="button" class="btn btn-icon ml-auto" aria-label="Close settings" @click="emit('close')"><Icon name="x" /></button>
    </div>
    <div v-if="showScope" class="border-line border-b px-4 py-2.5">
      <div class="flex items-center gap-2">
        <span id="settings-scope" class="text-muted text-[12.5px]">Applies to</span>
        <div class="seg" role="group" aria-labelledby="settings-scope">
          <button type="button" :class="{ on: scope === 'global' }" :aria-pressed="scope === 'global'" @click="scope = 'global'">All workspaces</button>
          <button type="button" :class="{ on: scope === 'workspace' }" :aria-pressed="scope === 'workspace'" @click="scope = 'workspace'">
            This workspace
          </button>
        </div>
      </div>
      <p class="text-muted mt-1.5 text-[12px] leading-snug" aria-live="polite">
        <template v-if="scope === 'workspace'">
          Changes here apply to <span class="text-ink">{{ ws.workspaceName.value }}</span> only; the rest follow the settings for all workspaces.
          <button v-if="ownCount" type="button" class="ul" @click="useGlobalAll">Use all-workspace settings</button>
        </template>
        <template v-else-if="ownCount">
          <span class="text-ink">{{ ws.workspaceName.value }}</span> has {{ ownCount }} setting{{ ownCount === 1 ? "" : "s" }} of its own, which apply there
          instead.
        </template>
        <template v-else>Changes here apply to every workspace that does not have its own.</template>
      </p>
    </div>

    <!-- STYLE -->
    <div
      v-if="props.tab === 'style'"
      class="scroll-thin min-h-0 flex-1 overflow-y-auto"
      :id="`${uid}-panel`"
      role="tabpanel"
      :aria-labelledby="`${uid}-tab-style`"
    >
      <section class="px-4 pt-4">
        <h3 class="pane-title mb-2 flex items-center justify-between">Preset<OwnBadge field="preset" /></h3>
        <div class="grid grid-cols-3 gap-1.5">
          <button
            v-for="p in PRESETS"
            :key="p.id"
            type="button"
            class="preset"
            :class="{ on: settings.preset === p.id }"
            :aria-pressed="settings.preset === p.id"
            @click="settings.preset = p.id"
          >
            {{ p.label }}
          </button>
        </div>
      </section>

      <section class="px-4 pt-5">
        <h3 class="pane-title mb-2">Element</h3>
        <select v-model="selected" class="field" aria-label="Element to style">
          <optgroup v-for="(els, g) in groups" :key="g" :label="String(g)">
            <option v-for="e in els" :key="e.id" :value="e.id">{{ e.label }}{{ overridden(e.id) ? " •" : "" }}</option>
          </optgroup>
        </select>
        <div class="sample md-doc mt-3" :class="{ dark: colorMode.value === 'dark' }" aria-hidden="true" v-html="sampleHtml" />
      </section>

      <section class="space-y-2.5 px-4 pt-4 pb-4">
        <div v-for="p in element.props" :key="p" class="prop-row">
          <label class="text-body text-[12.5px]" :for="`p-${p}`">{{ PROPS[p].label }}</label>
          <div class="flex min-w-0 items-center gap-1.5">
            <template v-if="PROPS[p].control === 'font'">
              <select
                :id="`p-${p}`"
                class="field"
                :value="fontIsCustom(value(p)) ? '__custom' : value(p)"
                @change="
                  setValue(p, ($event.target as HTMLSelectElement).value === '__custom' ? 'Inter, sans-serif' : ($event.target as HTMLSelectElement).value)
                "
              >
                <option value="">{{ presetValue(p) ? "Preset" : "Default" }}</option>
                <option v-for="f in FONTS" :key="f.value" :value="f.value">{{ f.label }}</option>
                <option value="__custom">Custom…</option>
              </select>
            </template>
            <template v-else-if="PROPS[p].control === 'select'">
              <select :id="`p-${p}`" class="field" :value="value(p)" @change="setValue(p, ($event.target as HTMLSelectElement).value)">
                <option value="">
                  {{ presetValue(p) ? `Preset (${PROPS[p].options!.find((o) => o.value === presetValue(p))?.label ?? presetValue(p)})` : "Default" }}
                </option>
                <option v-for="o in PROPS[p].options" :key="o.value" :value="o.value">{{ o.label }}</option>
              </select>
            </template>
            <template v-else-if="PROPS[p].control === 'color'">
              <input
                type="color"
                class="swatch"
                :value="hex(value(p) || effective(p))"
                :aria-label="`${PROPS[p].label} picker`"
                @input="setValue(p, ($event.target as HTMLInputElement).value)"
              />
              <input
                :id="`p-${p}`"
                class="field"
                :aria-invalid="!!invalid[p]"
                :aria-describedby="invalid[p] ? `p-${p}-err` : undefined"
                :value="value(p)"
                :placeholder="presetValue(p) || 'Default'"
                @change="setValue(p, ($event.target as HTMLInputElement).value.trim())"
              />
            </template>
            <template v-else>
              <input
                :id="`p-${p}`"
                class="field"
                :aria-invalid="!!invalid[p]"
                :aria-describedby="invalid[p] ? `p-${p}-err` : undefined"
                :value="value(p)"
                :placeholder="presetValue(p) || PROPS[p].placeholder || 'Default'"
                @change="setValue(p, ($event.target as HTMLInputElement).value.trim())"
              />
            </template>
            <button v-if="value(p)" type="button" class="btn btn-icon h-7 w-7" :aria-label="`Reset ${PROPS[p].label}`" title="Reset" @click="setValue(p, '')">
              <Icon name="reset" :size="14" />
            </button>
          </div>
          <input
            v-if="PROPS[p].control === 'font' && fontIsCustom(value(p))"
            class="field col-start-2 mt-1"
            :value="value(p)"
            placeholder="Any installed font, e.g. Inter, sans-serif"
            aria-label="Custom font"
            @change="setValue(p, ($event.target as HTMLInputElement).value.trim())"
          />
          <p v-if="invalid[p]" :id="`p-${p}-err`" class="col-start-2 text-[12px] leading-snug text-[var(--c-caution,#cf222e)]" role="alert">{{ invalid[p] }}</p>
        </div>
        <button v-if="overridden(selected)" type="button" class="ul text-muted text-[12.5px]" @click="resetElement">
          Reset {{ element.label.toLowerCase() }}
        </button>
      </section>

      <section class="border-line flex flex-wrap gap-1.5 border-t px-4 py-3">
        <button type="button" class="btn btn-line" @click="exportStyles"><Icon name="download" />Export</button>
        <button type="button" class="btn btn-line" @click="importStyles"><Icon name="upload" />Import</button>
        <button type="button" class="btn ml-auto" :disabled="!Object.keys(settings.styles).length" @click="resetAll"><Icon name="reset" />Reset all</button>
      </section>
    </div>

    <!-- SYNTAX -->
    <div
      v-else-if="props.tab === 'syntax'"
      class="scroll-thin min-h-0 flex-1 overflow-y-auto px-4 py-4"
      :id="`${uid}-panel`"
      role="tabpanel"
      :aria-labelledby="`${uid}-tab-syntax`"
    >
      <h3 class="pane-title mb-2 flex items-center justify-between">Flavour<OwnBadge field="profile" /></h3>
      <div class="space-y-1">
        <label v-for="id in profileIds" :key="id" class="flavour" :class="{ on: settings.profile === id }">
          <input type="radio" class="check mt-0.5" name="profile" :checked="settings.profile === id" @change="pickProfile(id)" />
          <span>
            <span class="block text-[13.5px] font-medium">{{ PROFILES[id].label }}</span>
            <span class="text-muted block text-[12.5px] leading-snug">{{ PROFILES[id].hint }}</span>
          </span>
        </label>
      </div>
      <div class="mt-5 mb-2 flex items-baseline justify-between">
        <h3 class="pane-title">Syntax</h3>
        <button v-if="changedFeatures" type="button" class="ul text-muted text-[12px]" @click="settings.featureOverrides = {}">
          Back to {{ PROFILES[settings.profile].label }}
        </button>
      </div>
      <div class="space-y-0.5">
        <label v-for="f in featureIds" :key="f" class="feature">
          <input type="checkbox" class="check" :checked="features[f]" @change="setFeature(f, ($event.target as HTMLInputElement).checked)" />
          <span class="text-[13px]">{{ FEATURES[f].label }}</span>
          <span class="text-muted ml-auto truncate pl-2 text-[11.5px]" :title="FEATURES[f].hint">{{ FEATURES[f].hint }}</span>
        </label>
      </div>
      <p class="text-muted mt-4 text-[12px] leading-relaxed">
        Raw HTML is always sanitised: scripts, frames, forms and styles that could cover the page are removed.
      </p>
    </div>

    <!-- VIEW -->
    <div
      v-else
      class="scroll-thin min-h-0 flex-1 space-y-5 overflow-y-auto px-4 py-4 text-[13.5px]"
      :id="`${uid}-panel`"
      role="tabpanel"
      :aria-labelledby="`${uid}-tab-view`"
    >
      <section>
        <h3 class="pane-title mb-2">Theme</h3>
        <p v-if="scope === 'workspace'" class="text-muted -mt-1 mb-2 text-[12px]">The theme is the same in every workspace.</p>
        <div class="flex gap-1.5">
          <button
            v-for="m in ['system', 'light', 'dark']"
            :key="m"
            type="button"
            class="preset flex-1"
            :class="{ on: colorMode.preference === m }"
            :aria-pressed="colorMode.preference === m"
            @click="colorMode.preference = m"
          >
            {{ m[0]!.toUpperCase() + m.slice(1) }}
          </button>
        </div>
      </section>
      <section class="space-y-2">
        <h3 class="pane-title mb-2">Layout</h3>
        <label class="feature"><input v-model="settings.showTree" type="checkbox" class="check" />File list<OwnBadge class="ml-auto" field="showTree" /></label>
        <label class="feature"
          ><input v-model="settings.showOutline" type="checkbox" class="check" />Table of contents<OwnBadge class="ml-auto" field="showOutline"
        /></label>
        <label class="feature"
          ><input v-model="settings.syncScroll" type="checkbox" class="check" />Preview follows the editor<OwnBadge class="ml-auto" field="syncScroll"
        /></label>
      </section>
      <section class="space-y-2">
        <h3 class="pane-title mb-2 flex items-center justify-between">Privacy<OwnBadge field="remoteImages" /></h3>
        <label class="feature items-start">
          <input v-model="settings.remoteImages" type="checkbox" class="check mt-0.5" />
          <span
            >Load images from other websites<span class="text-muted block text-[12px]"
              >Off (the default): they show as placeholders until clicked, so opening a document does not tell other sites you read it.</span
            ></span
          >
        </label>
      </section>
    </div>
  </aside>
</template>

<style scoped>
.preset {
  height: 32px;
  border-radius: 7px;
  border: 1px solid var(--line);
  font-size: 13px;
  color: var(--body);
}
.preset:hover {
  color: var(--ink);
  background: var(--chip);
}
.preset.on {
  border-color: var(--ink);
  color: var(--ink);
  font-weight: 500;
}
.prop-row {
  display: grid;
  grid-template-columns: 104px minmax(0, 1fr);
  align-items: center;
  gap: 4px 10px;
}
.swatch {
  flex: none;
  width: 32px;
  height: 32px;
  padding: 2px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--surface);
  cursor: pointer;
}
.sample {
  max-height: 180px;
  overflow: auto;
  padding: 14px 16px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--md-bg, var(--surface));
  max-width: none !important;
}
.flavour {
  display: flex;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  cursor: pointer;
}
.flavour:hover {
  background: var(--chip);
}
.flavour.on {
  background: var(--chip-on);
}
.seg {
  display: inline-flex;
  padding: 2px;
  border: 1px solid var(--line);
  border-radius: 8px;
}
.seg button {
  padding: 3px 9px;
  border-radius: 6px;
  font-size: 12.5px;
  color: var(--muted);
}
.seg button.on {
  background: var(--chip-on);
  color: var(--ink);
  font-weight: 500;
}
.feature {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 4px 2px;
  cursor: pointer;
}
</style>
