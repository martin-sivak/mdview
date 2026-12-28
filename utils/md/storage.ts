// localStorage that never throws. With site data blocked (Chrome's "Block all
// cookies and site data") even reading the `localStorage` property raises a
// SecurityError; unguarded, that broke app start-up and Nuxt's reload-on-error
// (whose loop guard needs sessionStorage, also blocked) reloaded the page
// endlessly. Plain TypeScript, so it is unit tested.

/** Values that could not be stored: kept for this page's life, so e.g. a finished tour is not offered again */
const memory = new Map<string, string>();

function store(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** True when localStorage can actually be written (blocked or full storage says no) */
export function hasLocalStorage(): boolean {
  const s = store();
  if (!s) return false;
  try {
    const k = "mdview.probe";
    s.setItem(k, "1");
    s.removeItem(k);
    return true;
  } catch {
    return false;
  }
}

export function lsGet(key: string): string | null {
  if (memory.has(key)) return memory.get(key)!;
  try {
    return store()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** False when the value could not be stored (blocked, or over quota); it is then remembered in memory only */
export function lsSet(key: string, value: string): boolean {
  try {
    const s = store();
    if (s) {
      s.setItem(key, value);
      memory.delete(key);
      return true;
    }
  } catch {
    /* fall through */
  }
  memory.set(key, value);
  return false;
}

export function lsRemove(key: string): void {
  memory.delete(key);
  try {
    store()?.removeItem(key);
  } catch {
    /* blocked */
  }
}
