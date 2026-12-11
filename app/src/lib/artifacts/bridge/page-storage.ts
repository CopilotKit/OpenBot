/*
 * STORAGE THAT LASTS WHILE THE PAGE IS OPEN, for a page that uses the browser's own.
 *
 * An artifact's page runs in `sandbox="allow-scripts"` with an opaque origin and never
 * `allow-same-origin`, so it reaches nothing of OpenBot's or another artifact's. The cost: every
 * browser refuses that origin its storage, and refuses it by throwing. Reading `localStorage`,
 * `sessionStorage` or `document.cookie` throws a SecurityError in Chrome and in Safari, so a
 * page that keeps a checklist or a setting the ordinary way stops at its first line, and the viewer
 * shows the error under it.
 *
 * Claude's artifacts live in the same kind of sandbox and keep their state in memory. This gives a
 * page that memory under the names it already uses: a `Storage` for `localStorage` and one for
 * `sessionStorage`, and a cookie jar for `document.cookie`, all held in this page and gone when it
 * closes, as a private window's are. Nothing is written anywhere, nothing reaches the viewer, and
 * the sandbox is exactly as it was. A page that wants storage that outlives it asks the person for
 * it with `openbot.use("storage")`.
 *
 * Only where the browser refuses: a page served somewhere its storage works keeps the real thing.
 */

/** The browser's storage under `name`, or null when reading it throws (the sandbox refuses it). */
function refused(read: () => unknown): boolean {
  try {
    read();
    return false;
  } catch {
    return true;
  }
}

/** A `Storage` held in memory: the methods, `length`, and items read and written as properties. */
export function memoryStorage(): Storage {
  const items = new Map<string, string>();
  const methods: Record<string, unknown> = {
    getItem: (key: unknown) => items.get(String(key)) ?? null,
    setItem: (key: unknown, value: unknown) => {
      items.set(String(key), String(value));
    },
    removeItem: (key: unknown) => {
      items.delete(String(key));
    },
    clear: () => items.clear(),
    key: (index: unknown) => [...items.keys()][Number(index)] ?? null,
  };
  const base: object =
    typeof Storage === "function" ? Object.create(Storage.prototype) : {};
  return new Proxy(base, {
    get(target, property) {
      if (typeof property === "symbol") return Reflect.get(target, property);
      if (property === "length") return items.size;
      if (Object.hasOwn(methods, property)) return methods[property];
      if (items.has(property)) return items.get(property);
      return Reflect.get(target, property);
    },
    set(_target, property, value) {
      if (typeof property === "symbol") return false;
      items.set(property, String(value));
      return true;
    },
    deleteProperty(_target, property) {
      if (typeof property === "string") items.delete(property);
      return true;
    },
    has(target, property) {
      return (
        (typeof property === "string" && items.has(property)) ||
        Reflect.has(target, property)
      );
    },
    ownKeys() {
      return [...items.keys()];
    },
    getOwnPropertyDescriptor(_target, property) {
      if (typeof property !== "string" || !items.has(property))
        return undefined;
      return {
        value: items.get(property),
        writable: true,
        enumerable: true,
        configurable: true,
      };
    },
  }) as Storage;
}

/**
 * `document.cookie` held in memory: reading gives `name=value; …`, writing sets one cookie, and a
 * cookie written already expired (`max-age=0`, an `expires` in the past) is removed, as a browser's.
 */
export function memoryCookies(): {
  get(): string;
  set(value: unknown): void;
} {
  const jar = new Map<string, string>();
  return {
    get: () =>
      [...jar]
        .map(([name, value]) => (name ? `${name}=${value}` : value))
        .join("; "),
    set(written) {
      const [pair = "", ...attributes] = String(written).split(";");
      const at = pair.indexOf("=");
      const name = (at === -1 ? "" : pair.slice(0, at)).trim();
      const value = (at === -1 ? pair : pair.slice(at + 1)).trim();
      let expired = false;
      for (const attribute of attributes) {
        const [key = "", ...rest] = attribute.split("=");
        const setting = rest.join("=").trim();
        const which = key.trim().toLowerCase();
        if (which === "max-age" && Number(setting) <= 0) expired = true;
        if (which === "expires") {
          const when = Date.parse(setting);
          if (!Number.isNaN(when) && when <= Date.now()) expired = true;
        }
      }
      if (expired) jar.delete(name);
      else jar.set(name, value);
    },
  };
}

/** Gives the page in-memory storage wherever the sandbox refuses it the browser's. */
export function installPageStorage(): void {
  for (const name of ["localStorage", "sessionStorage"] as const) {
    if (!refused(() => window[name])) continue;
    try {
      Object.defineProperty(window, name, {
        value: memoryStorage(),
        configurable: true,
        enumerable: true,
        writable: false,
      });
    } catch {
      // A browser that won't let the name be given: the page meets the browser's own refusal.
    }
  }
  if (refused(() => document.cookie)) {
    const cookies = memoryCookies();
    try {
      Object.defineProperty(document, "cookie", {
        get: cookies.get,
        set: cookies.set,
        configurable: true,
        enumerable: true,
      });
    } catch {
      // As above.
    }
  }
}
