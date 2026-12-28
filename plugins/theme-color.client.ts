// The browser bar colour follows the in-app theme on every page. The two
// theme-color tags from nuxt.config pick by the system scheme; with a theme
// chosen in the app both get its background, and "system" puts back their
// own colours (kept in data-system). Pages can replace <head> tags as you
// navigate, so it is re-applied after each page change too.
import { watch } from "vue";

export default defineNuxtPlugin((nuxtApp) => {
  const mode = useColorMode();
  const apply = () => {
    for (const m of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
      m.dataset.system ??= m.content;
      m.content = mode.preference === "system" ? m.dataset.system : mode.value === "dark" ? "#0d0f10" : "#f6f6f2";
    }
  };
  watch(() => [mode.preference, mode.value], apply, { immediate: true, flush: "post" });
  nuxtApp.hook("page:finish", () => {
    requestAnimationFrame(apply);
  });
});
