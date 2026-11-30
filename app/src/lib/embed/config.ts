/**
 * Embedded mode: the app runs inside a host page and talks to an OpenBot server on another origin.
 *
 * Standalone, nothing is configured and every API path stays relative to the page's own origin. A
 * host either calls `configureEmbed` or announces its settings on `window.__OPENBOT_EMBED__` before
 * the app starts; the global is read once, lazily, the first time anything asks.
 */
export type EmbedConfig = {
  apiBaseUrl: string;
  getAssertion: () => Promise<string>;
  onSignedOut?: () => void;
};

declare global {
  interface Window {
    __OPENBOT_EMBED__?: EmbedConfig;
  }
}

let configured: EmbedConfig | undefined;
let globalRead = false;
let globalError: Error | undefined;
/** Counts each configuration, so what was decided under one (a sign-out) can tell a new one from it. */
let generation = 0;

function assertOrigin(apiBaseUrl: string): void {
  let url: URL;
  try {
    url = new URL(apiBaseUrl);
  } catch {
    throw new Error(`apiBaseUrl is not a valid URL: ${apiBaseUrl}`);
  }
  const httpOrigin = url.protocol === "http:" || url.protocol === "https:";
  const bare = url.pathname === "/" && !url.search && !url.hash;
  if (!httpOrigin || !bare) {
    throw new Error(
      `apiBaseUrl must be an http(s) origin with no path, query or hash: ${apiBaseUrl}`,
    );
  }
}

export function configureEmbed(c: EmbedConfig): void {
  assertOrigin(c.apiBaseUrl);
  configured = c;
  generation++;
}

/** Which configuration is in force: a different number each time the host configures the app again. */
export function embedConfigGeneration(): number {
  return generation;
}

export function embedConfig(): EmbedConfig | undefined {
  if (!configured && !globalRead) {
    globalRead = true;
    if (typeof window !== "undefined" && window.__OPENBOT_EMBED__) {
      try {
        configureEmbed(window.__OPENBOT_EMBED__);
      } catch (e) {
        globalError = e instanceof Error ? e : new Error(String(e));
      }
    }
  }
  if (!configured && globalError) throw globalError;
  return configured;
}

/** An API path as the browser should request it: unchanged standalone, absolute when embedded. */
export function apiUrl(path: string): string {
  const c = embedConfig();
  return c ? new URL(path, c.apiBaseUrl).href : path;
}

export function resetEmbedForTests(): void {
  configured = undefined;
  globalRead = false;
  globalError = undefined;
  generation++;
}
