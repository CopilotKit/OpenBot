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

/**
 * Whether `next` reaches another OpenBot or asks the host another way: a different server, or a
 * different `getAssertion`. A host that only repeats itself, or changes `onSignedOut`, configures the
 * same thing again.
 */
function changes(next: EmbedConfig): boolean {
  return (
    !configured ||
    new URL(configured.apiBaseUrl).origin !== new URL(next.apiBaseUrl).origin ||
    configured.getAssertion !== next.getAssertion
  );
}

export function configureEmbed(c: EmbedConfig): void {
  assertOrigin(c.apiBaseUrl);
  const changed = changes(c);
  configured = c;
  // Only a change is a new configuration: a host repeating itself must not undo a sign-out.
  if (changed) generation++;
}

/**
 * Which configuration is in force: a different number each time the host configures the app with a
 * different server or a different `getAssertion`.
 */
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

/**
 * What else keeps state about the configuration and is cleared with it in tests: the session code
 * (lib/embed/session.ts) registers its own reset here, which this module cannot import.
 */
const testResets: (() => void)[] = [];

export function onEmbedResetForTests(reset: () => void): void {
  testResets.push(reset);
}

export function resetEmbedForTests(): void {
  configured = undefined;
  globalRead = false;
  globalError = undefined;
  generation++;
  for (const reset of testResets) reset();
}
