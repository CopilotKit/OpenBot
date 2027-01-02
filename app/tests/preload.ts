/**
 * Loaded before any test file, so a component that portals can be rendered at all.
 *
 * Base UI decides ONCE, while its module is first evaluated, whether its isomorphic layout effect
 * is `useLayoutEffect` or a no-op:
 *
 *     export const useIsoLayoutEffect = typeof document !== 'undefined' ? useLayoutEffect : noop;
 *
 * Every DOM test here registers happy-dom in its own `beforeAll`, which is far too late: bun walks
 * all the test files into one process, so whichever of them imports a route first pulls Base UI in
 * while `document` is still undefined, and the no-op is what every later file gets. A portal needs
 * that effect to resolve its container — so `Dialog` mounts nothing, forever, and a test that opens
 * one is left asserting against an empty `<body>` with no error to explain it.
 *
 * Worse, it decided that by import order. The same test passed on its own and failed in the suite,
 * which is the failure `test-preload.ts` exists to stop in the other direction.
 *
 * So the DOM is registered here, that one module is evaluated against it, and the DOM is taken away
 * again. Nothing else is left holding browser globals: server and worker tests run exactly as
 * before, and each DOM test file still registers and unregisters its own happy-dom.
 *
 * `./react-teardown` comes first: it has to evaluate React's scheduler before anything else does,
 * and from then on every `GlobalRegistrator.unregister()` settles React's work before the document
 * goes.
 *
 * THE ORGANIZATION EVERY TEST WORKS IN. The app learns which organization the person is working in
 * from the server before it asks for anything else (src/lib/organizations/current.ts), and a request
 * made before that throws. A test draws one screen against a server it fakes, with no sign-in in
 * front of it, so each test starts in `default`, the organization those servers answer for. A test
 * about the organization itself (organizations.test.tsx) sets its own.
 */

import "./react-teardown";
/* No test lets React drop a render that suspended inside `act` (./dropped-suspense.ts). */
import "./dropped-suspense";
import { afterEach, beforeEach, mock } from "bun:test";
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { onlineManager } from "@tanstack/react-query";
import { FIND_WITHIN_MS } from "../../tests/support/wait-until";
import { forgetTranscripts } from "../src/lib/copilot/kept-transcripts";
import { noteAnswer } from "../src/lib/desktop/reachability";
import { setCurrentOrganization } from "../src/lib/organizations/current";
import { forgetThePage } from "../src/lib/page-memory";
import { takeNotServed } from "./organizations-served";
import {
  changedSince,
  noteEveryClientsKeyDefaults,
  putSettingsBack,
  settingsOf,
} from "./query-client-settings";

/* Before the app's query client is made below, so the key defaults it is given are noted too. */
noteEveryClientsKeyDefaults();

setCurrentOrganization("default");
beforeEach(() => setCurrentOrganization("default"));

/*
 * NO REQUEST WENT TO AN ORGANIZATION THE FAKE SERVER DOESN'T SERVE. A fake that lists the person's
 * organizations through app/tests/organizations-served.ts notes every request it is given that is
 * addressed to another one: the window moved, and the test's answers were no longer what it read,
 * so it passed or failed by accident. Checked after every test, the real-browser ones too (their
 * pages report through renderer-crash.ts's binding), and forgotten before the next.
 */
beforeEach(() => {
  takeNotServed();
});
afterEach(() => {
  const elsewhere = takeNotServed();
  if (elsewhere.length > 0)
    throw new Error(
      `Requests went to an organization the fake server doesn't serve, so the window moved and the test read another organization's answers (app/tests/organizations-served.ts): ${elsewhere.join(", ")}`,
    );
});

/*
 * NOTHING KEPT OF A CONVERSATION FROM ONE TEST TO THE NEXT. What a conversation showed is kept in
 * memory for the page (src/lib/copilot/kept-transcripts.ts), and every test file here is one page:
 * a conversation one test opened would be drawn, from memory, in the next test that opens it, before
 * that test's own history answered. Each test starts as a page just loaded, with nothing kept.
 */
beforeEach(() => forgetTranscripts());

/*
 * NOTHING ELSE THE PAGE KEEPS IN MEMORY EITHER: the folds a test opened, the agents of conversations
 * it left, the turns it was running, what it queued to send (src/lib/page-memory.ts, where each such
 * store says how it is forgotten). A fold one test opened was still open in the next, so a stored
 * conversation drew its steps opened, but only when the nightly shuffled run put that test after one
 * that opened it (channel-opens-history-first.test.tsx, seed 2).
 */
beforeEach(() => forgetThePage());

/*
 * EVERY TEST STARTS WITH OPENBOT ANSWERING. Whether OpenBot answered the last request is one fact for
 * the page (src/lib/desktop/reachability.ts), and in a browser a request that got no answer shows
 * the connection line and holds every read until OpenBot answers again
 * (src/lib/desktop/connection-lost.ts). A test that failed a request at the network would leave
 * every later test's reads waiting. So before each test, the last request was answered and the
 * client is online, as on a page just loaded.
 */
beforeEach(() => {
  void noteAnswer(new Response(null, { status: 204 }));
  onlineManager.setOnline(true);
});

/*
 * msw's `HttpResponse` extends its `FetchResponse`, and `setupServer().listen()` re-parents that
 * class onto whatever `Response` is global at the time; `close()` puts back the one it found then.
 * A DOM test that listens while happy-dom is registered leaves every later file's `HttpResponse`
 * built on that file's happy-dom `Response`, whose window is gone: its `json()` reads an empty body
 * ("JSON Parse error: Unexpected EOF" in app/workbench/api on a CI shard, passing on its own). So
 * before each test, a `FetchResponse` that is not on the global `Response` (a listening server put
 * it there) goes back on the platform's, as a test file run alone has it.
 */
const PLATFORM_RESPONSE = globalThis.Response;
const FETCH_RESPONSE = Object.getPrototypeOf(
  (await import("msw")).HttpResponse,
) as typeof Response;
beforeEach(() => {
  if (Object.getPrototypeOf(FETCH_RESPONSE) === globalThis.Response) return;
  Object.setPrototypeOf(FETCH_RESPONSE, PLATFORM_RESPONSE);
  Object.setPrototypeOf(FETCH_RESPONSE.prototype, PLATFORM_RESPONSE.prototype);
});

GlobalRegistrator.register();
/* `@base-ui/utils` is not a dependency of this package; the react package that owns it is. */
await import("@base-ui/react/dialog");
printNodesShortly(globalThis.Node);
GlobalRegistrator.unregister();

/*
 * EVERY TEST STARTS WITH THE PAGE'S PLACES IN FLIGHT FREE. The app has only so many requests in
 * flight at once (`REQUESTS_AT_ONCE`, src/lib/client.ts), one count for the page, and a test whose
 * fake server never answered would leave every later test's requests waiting their turn behind it.
 * Imported after Base UI above, which the client's own imports must not evaluate first.
 */
const { freeEveryPlace } = await import("../src/lib/client");
beforeEach(() => freeEveryPlace());

/*
 * EVERY TEST STARTS WITH NOTHING READ. The app has one query client (src/query-client.ts), and bun
 * runs the test files one after another in one process, so whatever one file left in it is what
 * the next file's first test started with. A deployment answer left by another file was read as
 * this server's: app/tests/bot-change-only-what-changed.test.tsx passed on its own and failed after
 * host-token-admin.test.tsx, whose deployment answer said nothing of partialBotChanges. The same
 * holds between the tests of one file, which the nightly shuffled run (shuffled-tests.yml) runs in
 * any order: each test starts as a page just loaded, as TanStack Query's testing guide has it ("the
 * QueryClient gets cleared before every test"). A file that seeds the client for all its tests does
 * it in `beforeEach`.
 */
const { queryClient } = await import("../src/query-client");
/*
 * Clearing it also drops any read of the deployment on its way: every answer taken from the
 * deployment reads it through one query of this client (lib/deployment/queries.ts).
 */
beforeEach(() => queryClient.clear());

/*
 * AND WITH THE CLIENT'S OWN SETTINGS. `setDefaultOptions` replaces them whole, so a file that set
 * `{ queries: { retry: false } }` and never put them back took the app's `queryKeyHashFn` from every
 * file after it: organizations.test.tsx, which holds each organization's answers apart, passed alone
 * and failed after memory-paging.test.tsx or memory-prompt-import.test.tsx. They are read here as the
 * app made them, and put back after every test (./query-client-settings.ts). A test sets what it
 * wants in the test or in `beforeEach`; a change made at a file's top or in its `beforeAll` is put
 * back too, and fails the test it would have reached, so it is moved rather than silently lost.
 */
const APP_SETTINGS = settingsOf(queryClient);
// The app gives its client key defaults as it is made (lib/desktop/connection-lost.ts): none noted means the client was made before the noting began.
if (APP_SETTINGS.queries.size === 0)
  throw new Error(
    "The app's query client was made before its key defaults were noted: call noteEveryClientsKeyDefaults() before anything loads src/query-client.ts.",
  );
beforeEach(() => {
  const changed = changedSince(queryClient, APP_SETTINGS);
  if (changed.length === 0) return;
  putSettingsBack(queryClient, APP_SETTINGS);
  throw new Error(
    `The app's query client was changed outside a test (${changed.join(", ")}): its settings are put back after every test, so give them in the test or in beforeEach, never at a file's top or in beforeAll (app/tests/query-client-settings.ts).`,
  );
});
afterEach(() => putSettingsBack(queryClient, APP_SETTINGS));

/*
 * EVERY TEST STARTS WITH A BROWSER THAT HOLDS NOTHING: no cookies, nothing in local or session
 * storage, nothing in the memory kept in their place. That is done for every package's tests, the
 * desktop's too, by tests/support/each-test-starts-clean.ts, which every bunfig.toml loads after
 * this file. A DOM test file registers one happy-dom window for all its tests, so a cookie one test
 * set was still there for the next (second-organization.test.tsx's entry-address cookie).
 */

/*
 * EVERY TESTING LIBRARY WAIT WAITS AS LONG AS A BUSY MACHINE NEEDS. A `findBy…` or `waitFor` with
 * no limit of its own waits FIND_WITHIN_MS (tests/support/wait-until.ts, which says why), not
 * Testing Library's one second, which a screen's first drawing outlasted on a busy machine.
 *
 * Set on the Testing Library the test files import, once a file has imported it, before each test.
 * Never imported here: its first import reads whether a DOM is up (its `screen`, and React DOM's
 * own checks), and this file runs before any test file registers one. It is read from the module
 * cache instead, as the same module instance every test file's `@testing-library/react` uses.
 */
const testingLibrary = realpathSync(
  createRequire(join(import.meta.dir, "..", "package.json")).resolve(
    "@testing-library/react",
  ),
);
const testingLibraryDom = createRequire(testingLibrary).resolve(
  "@testing-library/dom",
);
beforeEach(() => {
  const dom = require.cache[testingLibraryDom]?.exports as
    | { configure(config: { asyncUtilTimeout: number }): void }
    | undefined;
  dom?.configure({ asyncUtilTimeout: FIND_WITHIN_MS });
});

/** The longest stretch of a node's markup a failed assertion prints. */
const PRINTED_NODE_CHARS = 300;

/**
 * A DOM node in a failed assertion is printed as its own markup, cut short, and not as everything it can reach.
 *
 * Bun prints the value a failed matcher received, and it printed a happy-dom node by walking every property it could
 * reach: its window and document, and the `__reactFiber$` and `__reactProps$` that React keeps on each element it
 * renders, which lead on to every component, query and client in the tree. The walk is synchronous, so a `waitFor`
 * whose check failed while it waited held the whole event loop until the walk was done. One failed
 * `expect(dialog).toBeNull()` in recorder-browsers.test.tsx took 3.3 s here and 8.8 s on GitHub's runner, where its test
 * timed out: the fake DELETE the test had just let go could not answer until the print was over. And what it printed
 * was the window's globals rather than the element.
 *
 * `Bun.inspect.custom` is what Bun's printer asks an object for first (bun.com/docs/runtime/utils; it is Node's
 * `util.inspect.custom`). happy-dom's `Node` is one class for every window a file registers, so set once here it holds
 * for every file.
 */
function printNodesShortly(node: typeof Node): void {
  Object.defineProperty(node.prototype, Bun.inspect.custom, {
    configurable: true,
    value(this: Node): string {
      // Read by its node type, not `instanceof Element`: a node can be printed after its file took the DOM away.
      const markup =
        this.nodeType === 1
          ? (this as Element).outerHTML
          : `${this.nodeName} ${JSON.stringify(this.textContent ?? "")}`;
      return markup.length > PRINTED_NODE_CHARS
        ? `${markup.slice(0, PRINTED_NODE_CHARS)}…`
        : markup;
    },
  });
}

/**
 * `markFor` globs the vendored brand marks, and `import.meta.glob` is Vite's — under `bun test` it
 * is undefined and calling it throws. Anything that renders the New Bot dialog imports it
 * transitively, so without this every such file would need its own stub, and two of them passed
 * only because a stub in a *different* file leaked process-wide: exactly the walk-order dependency
 * the note above exists to stop.
 *
 * Null for every brand, which is a real state — a row can have no mark. A file that needs a mark
 * drawn calls `mock.module` itself and wins, because a later registration replaces this one.
 */
mock.module("../src/lib/marks", () => ({ markFor: () => null }));
