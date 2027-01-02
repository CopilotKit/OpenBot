import {
  type DefaultOptions,
  hashKey,
  type MutationKey,
  QueryClient,
  type QueryKey,
} from "@tanstack/react-query";

/**
 * THE APP'S QUERY CLIENT KEEPS ITS OWN SETTINGS FROM ONE TEST TO THE NEXT.
 *
 * The app has one query client (src/query-client.ts), and bun walks every test file into one
 * process, so a setting one file gave it stood for every file after it. TanStack Query's
 * `setDefaultOptions` replaces the client's settings whole (it does not merge), so a file that set
 * `{ queries: { retry: false } }` took away the app's own `queryKeyHashFn` as well, the rule that
 * keeps each organization's answers apart, and its `staleTime` and retry rule with it. Three files did
 * it and never put it back (memory-paging, memory-prompt-import and bot-browser-sign-ins; a fourth,
 * learning-offered, was fixed by itself alone), and organizations.test.tsx's "every cached answer is kept under the
 * organization it was asked in" failed after any of them, while passing alone. CI never saw it: its
 * shards give each file a process of its own (scripts/test-ci.ts).
 *
 * So the preload (./preload.ts) reads the client's settings as the app made them, before any test
 * file runs, and puts them back after every test, beside emptying its cache before every test, as
 * TanStack Query's testing guide has each test start from a client as the app makes it. Its
 * settings are three things: the default options, and the defaults given to query keys and to
 * mutation keys (`setQueryDefaults`, `setMutationDefaults`). TanStack keeps the last two where
 * nothing outside it can read them, so every client's calls are noted here as they are made
 * (`noteEveryClientsKeyDefaults`), which the preload turns on before it loads the app's client.
 *
 * A setting a test wants is given in the test or in its file's `beforeEach`, never at the file's top
 * or in its `beforeAll`, where only the first test would get it. A file that changes them outside
 * its tests fails its next test, naming what changed (`changedSince`), rather than letting its later
 * tests run without what it meant to set. app/tests/query-client-put-back.test.ts holds this to it.
 */

type QueryDefaults = Parameters<QueryClient["setQueryDefaults"]>[1];
type MutationDefaults = Parameters<QueryClient["setMutationDefaults"]>[1];
type Noted = {
  queries: Map<string, { key: QueryKey; options: QueryDefaults }>;
  mutations: Map<string, { key: MutationKey; options: MutationDefaults }>;
};

/** The key defaults each client was given, as TanStack keeps them: the last given for each key. */
const noted = new WeakMap<QueryClient, Noted>();
const NOTING = Symbol.for("openbot.tests.noteEveryClientsKeyDefaults");

function notedFor(client: QueryClient): Noted {
  let found = noted.get(client);
  if (!found) {
    found = { queries: new Map(), mutations: new Map() };
    noted.set(client, found);
  }
  return found;
}

/**
 * From now on, every query client notes the key defaults it is given, so they can be read and put
 * back. Turned on once, before the app's client is made.
 */
export function noteEveryClientsKeyDefaults(): void {
  const prototype = QueryClient.prototype as QueryClient & {
    [NOTING]?: true;
  };
  if (prototype[NOTING]) return;
  prototype[NOTING] = true;
  // Each method's own generics made concrete: what is noted is handed back unchanged.
  const setQueryDefaults = prototype.setQueryDefaults as (
    this: QueryClient,
    key: QueryKey,
    options: QueryDefaults,
  ) => void;
  const setMutationDefaults = prototype.setMutationDefaults as (
    this: QueryClient,
    key: MutationKey,
    options: MutationDefaults,
  ) => void;
  function notingQueryDefaults(
    this: QueryClient,
    key: QueryKey,
    options: QueryDefaults,
  ): void {
    notedFor(this).queries.set(hashKey(key), { key, options });
    setQueryDefaults.call(this, key, options);
  }
  function notingMutationDefaults(
    this: QueryClient,
    key: MutationKey,
    options: MutationDefaults,
  ): void {
    notedFor(this).mutations.set(hashKey(key), { key, options });
    setMutationDefaults.call(this, key, options);
  }
  prototype.setQueryDefaults =
    notingQueryDefaults as QueryClient["setQueryDefaults"];
  prototype.setMutationDefaults =
    notingMutationDefaults as QueryClient["setMutationDefaults"];
}

/** A client's settings at one moment. */
export type ClientSettings = { defaults: DefaultOptions } & Noted;

/** A copy of the default options, one level into `queries` and `mutations`, so a change made to them in place is seen. */
function copyOf(defaults: DefaultOptions): DefaultOptions {
  return {
    ...defaults,
    ...(defaults.queries && { queries: { ...defaults.queries } }),
    ...(defaults.mutations && { mutations: { ...defaults.mutations } }),
  };
}

/** The client's settings as they are now. */
export function settingsOf(client: QueryClient): ClientSettings {
  const { queries, mutations } = notedFor(client);
  return {
    defaults: copyOf(client.getDefaultOptions()),
    queries: new Map(queries),
    mutations: new Map(mutations),
  };
}

function sameValues(a: object | undefined, b: object | undefined): boolean {
  const left = Object.entries(a ?? {});
  const right = (b ?? {}) as Record<string, unknown>;
  return (
    left.length === Object.keys(right).length &&
    left.every(([name, value]) => name in right && right[name] === value)
  );
}

/** What is different now from `was`, named; empty when nothing is. */
export function changedSince(
  client: QueryClient,
  was: ClientSettings,
): string[] {
  const now = settingsOf(client);
  const changed: string[] = [];
  const { queries, mutations, ...rest } = now.defaults;
  const {
    queries: wasQueries,
    mutations: wasMutations,
    ...wasRest
  } = was.defaults;
  if (!sameValues(rest, wasRest)) changed.push("its default options");
  if (!sameValues(queries, wasQueries))
    changed.push("its default options for queries");
  if (!sameValues(mutations, wasMutations))
    changed.push("its default options for mutations");
  for (const [hash, entry] of now.queries)
    if (was.queries.get(hash)?.options !== entry.options)
      changed.push(`the defaults of the query key ${hash}`);
  for (const [hash, entry] of now.mutations)
    if (was.mutations.get(hash)?.options !== entry.options)
      changed.push(`the defaults of the mutation key ${hash}`);
  return changed;
}

/**
 * The client's settings back as they were in `was`. A key given defaults since then is given none:
 * TanStack has no way to remove a key's entry, but an entry of no options adds nothing to any
 * query's or mutation's options.
 */
export function putSettingsBack(
  client: QueryClient,
  was: ClientSettings,
): void {
  client.setDefaultOptions(copyOf(was.defaults));
  const now = notedFor(client);
  for (const [hash, entry] of [...now.queries]) {
    const before = was.queries.get(hash);
    if (before?.options === entry.options) continue;
    client.setQueryDefaults(entry.key, before?.options ?? {});
    if (!before) now.queries.delete(hash);
  }
  for (const [hash, entry] of [...now.mutations]) {
    const before = was.mutations.get(hash);
    if (before?.options === entry.options) continue;
    client.setMutationDefaults(entry.key, before?.options ?? {});
    if (!before) now.mutations.delete(hash);
  }
}
