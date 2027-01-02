import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  spyOn,
  test,
} from "bun:test";
import { runInNewContext } from "node:vm";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { recordNeverLeft } from "@/lib/channels/unsent-record";
import {
  installAppErrorReporting,
  ReportedErrorComponent,
  resetAppErrorReports,
  stackFiles,
} from "@/lib/error-reporting";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { router as appRouter } from "@/router";
import { settleReactWork } from "./settle-react-work";

/**
 * An error the app did not handle reaches OpenBot's own server, at the API's app-errors address,
 * never a telemetry service: the browser holds no key. The router's error screen sends one report
 * for the error it shows, however often it draws; so do an error the page throws and a promise
 * nobody handled. Before the person's organization is known (signing in) a report goes to the
 * address that names no organization, and the once-per-error and ten-per-page bounds hold across both.
 */

const APP_ERRORS = "/api/v2/organizations/default/app-errors";
const SIGNED_OUT_APP_ERRORS = "/api/v2/app-errors";
const originalFetch = globalThis.fetch;
let reports: {
  url: string;
  body: Record<string, unknown>;
  key: string | null;
  keepalive: boolean | undefined;
}[] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});
beforeEach(() => {
  reports = [];
  resetAppErrorReports();
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      reports.push({
        url: String(input),
        body: JSON.parse(String(init?.body ?? "{}")),
        key: new Headers(init?.headers).get("idempotency-key"),
        keepalive: init?.keepalive,
      });
      return new Response(null, { status: 204 });
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** A screen that throws as it draws, behind the app's own error screen. */
function renderBrokenScreen(message: string) {
  const root = createRootRoute();
  const broken = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => {
      throw new TypeError(message);
    },
  });
  const router = createRouter({
    routeTree: root.addChildren([broken]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    defaultErrorComponent: appRouter.options.defaultErrorComponent,
  });
  return render(<RouterProvider router={router} />);
}

test("a stack's addresses are read as Chromium, WebKit and Firefox write them, top first", () => {
  // Cloudflare's refusal on OpenBot Cloud, 3 December 2026, as each engine wrote it.
  expect(
    stackFiles(
      "TypeError: This document requires 'TrustedHTML' assignment.\n    at HTMLDocument.c (https://my.open.bot/sign:291:154)",
    ),
  ).toEqual(["https://my.open.bot/sign"]);
  expect(stackFiles("c@https://my.open.bot/sign:291:145")).toEqual([
    "https://my.open.bot/sign",
  ]);
  // And as Firefox 161 wrote it, on the home page, 6 December 2026.
  expect(stackFiles("c@https://my.open.bot/:321:143\n")).toEqual([
    "https://my.open.bot/",
  ]);
  // OpenBot's own files, on a port, a frame with no name, and a line the engine wrote no address for.
  expect(
    stackFiles(
      "TypeError: x\n    at https://openbot.test/fixture.js:18441:15\n    at f (http://localhost:5173/src/lib/a.tsx?t=1:3:9)\n    at new Promise (<anonymous>)",
    ),
  ).toEqual([
    "https://openbot.test/fixture.js",
    "http://localhost:5173/src/lib/a.tsx?t=1",
  ]);
  expect(
    stackFiles("parse@[native code]\n@https://openbot.test/fixture.js:1:2"),
  ).toEqual(["https://openbot.test/fixture.js"]);
  expect(stackFiles(undefined)).toEqual([]);
});

/**
 * FOUND ON OPENBOT CLOUD, 6 December 2026. Firefox refuses Cloudflare's loader in its hidden frame,
 * as Chromium and WebKit do, but in its own words: Firefox names no Trusted Type, so the refusal
 * wasn't recognised and 69 reached PostHog from Firefox 161 in two days, enough to set off the alert
 * for a spike in error kinds. Each was the frame's TypeError with one line of stack, in the page's
 * own markup: `c@https://…/:321:143`.
 */
const FIREFOX_REFUSAL =
  "Element.innerHTML setter: Sink type mismatch violation blocked by CSP";

/** An error made in another realm, as a frame's is: not `instanceof` this window's `Error`. */
function frameTypeError(message: string, stack: string): Error {
  const error = runInNewContext(
    `new TypeError(${JSON.stringify(message)})`,
  ) as Error;
  error.stack = stack;
  return error;
}

/** An error nobody caught reaching the window, with where Firefox says it was thrown. */
function throwAtWindow(
  error: Error,
  file: string,
  line: number,
  column: number,
) {
  window.dispatchEvent(
    new ErrorEvent("error", {
      error,
      message: `TypeError: ${error.message}`,
      filename: file,
      lineno: line,
      colno: column,
    }),
  );
}

test("Firefox's refusal of Cloudflare's loader is not reported, and OpenBot's own Firefox refusals are", async () => {
  // Cloudflare's script at the end of the page's body, naming its loader.
  const cloudflare = document.createElement("script");
  cloudflare.text =
    "(function(){var a='/cdn-cgi/challenge-platform/scripts/jsd/main.js'})();";
  document.body.append(cloudflare);
  try {
    installAppErrorReporting();
    const page = window.location.href;
    // Cloudflare's: made in its frame, thrown from the page's own markup.
    const cloudflares = frameTypeError(FIREFOX_REFUSAL, `c@${page}:321:143\n`);
    expect(cloudflares instanceof Error).toBe(false);
    throwAtWindow(cloudflares, page, 321, 143);
    // OpenBot's own refusals, the same message from its own file: in a frame, and in this window.
    const ownFile = new URL("/assets/index-a1b2c3.js", page).href;
    throwAtWindow(
      frameTypeError(
        "HTMLScriptElement.src setter: Sink type mismatch violation blocked by CSP",
        `draw@${ownFile}:12:34\n`,
      ),
      ownFile,
      12,
      34,
    );
    const inWindow = new TypeError(FIREFOX_REFUSAL);
    inWindow.stack = `paint@${ownFile}:56:78\n`;
    throwAtWindow(inWindow, ownFile, 56, 78);
    await waitFor(() => expect(reports).toHaveLength(2));
    await settleReactWork();
    expect(reports.map((report) => report.body.message)).toEqual([
      "HTMLScriptElement.src setter: Sink type mismatch violation blocked by CSP",
      FIREFOX_REFUSAL,
    ]);
    for (const report of reports)
      expect(String(report.body.stack)).toContain("/assets/index-a1b2c3.js");
  } finally {
    cloudflare.remove();
  }
});

/**
 * FOUND ON OPENBOT CLOUD, 11 December 2026. A browser extension's errors and scripts the browser
 * puts in the page were told to OpenBot as its own, and set off the alert for a new kind of error.
 * Each as the browser hands it to the page, with OpenBot at this test page's address; the
 * extension's id is made up.
 */
test("a browser extension's and an injected script's errors are not reported, and OpenBot's own still are", async () => {
  installAppErrorReporting();
  const page = window.location.href;
  const extension = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
  // A Chrome extension's main-world script making lit-html's Trusted Types policy a second time.
  const lit = new TypeError(
    `Failed to execute 'createPolicy' on 'TrustedTypePolicyFactory': Policy with name "lit-html" already exists.`,
  );
  lit.stack = `TypeError: ${lit.message}\n    at ${extension}/scripts/main-world.js:2130:22\n    at ${extension}/scripts/main-world.js:14498:3`;
  throwAtWindow(lit, `${extension}/scripts/main-world.js`, 2130, 22);
  // An extension's setter in Cloudflare's loader's way, from the page's markup.
  const polyfill = new TypeError(
    "Failed to set the 'innerHTML' property on 'Element': This document requires 'TrustedHTML' assignment.",
  );
  polyfill.stack = `TypeError: ${polyfill.message}\n    at HTMLScriptElement.set [as innerHTML] (${extension}/main-world-polyfills.js:1:4868)\n    at HTMLDocument.c (${page}:321:154)`;
  throwAtWindow(polyfill, `${extension}/main-world-polyfills.js`, 1, 4868);
  // Firefox on iOS's reader view, a script it puts in the page: WebKit names it by the page's address.
  const reader = new TypeError(
    "undefined is not an object (evaluating 'window.__firefox__.reader')",
  );
  reader.stack = `global code@${page}:1:19`;
  throwAtWindow(reader, page, 1, 19);
  const firefox = new ReferenceError("Can't find variable: __firefox__");
  firefox.stack = `global code@${page}:1:12`;
  throwAtWindow(firefox, page, 1, 12);
  // A Safari web extension calling its app, a promise nobody handled, with no stack.
  const native = new Error(
    "Invalid call to runtime.sendNativeMessage(). The operation couldn’t be completed. (SFErrorDomain error 3.).",
  );
  native.stack = "";
  rejectUnhandled(native);

  // OpenBot's own, from its own file: told, even in words an extension is known to throw.
  const ownFile = new URL("/assets/web-push-words-D7o7ZyHS.js", page).href;
  const own = new TypeError(
    "Cannot read properties of undefined (reading 'toLowerCase')",
  );
  own.stack = `TypeError: ${own.message}\n    at a (${ownFile}:2:8747)\n    at Array.find (<anonymous>)`;
  throwAtWindow(own, ownFile, 2, 8747);
  const ownInvalidated = new Error("Extension context invalidated.");
  ownInvalidated.stack = `Error: ${ownInvalidated.message}\n    at send (${ownFile}:9:1)`;
  rejectUnhandled(ownInvalidated);
  // And an error with no stack at all, in words of its own.
  rejectUnhandled(new Error("Load failed"));

  await waitFor(() => expect(reports).toHaveLength(3));
  await settleReactWork();
  expect(reports.map((report) => report.body.message)).toEqual([
    "Cannot read properties of undefined (reading 'toLowerCase')",
    "Extension context invalidated.",
    "Load failed",
  ]);
});

/**
 * FOUND ON OPENBOT 1.2.23, 16 December 2026: Edge on Windows set a script's text in the page, the
 * page's Trusted Types rule refused it, and the refusal was told as OpenBot's own, setting off the
 * alert for a new kind of error. Every line of its stack was code run from a string, which OpenBot
 * never runs. As Edge handed it to the page.
 */
test("an error from code run from a string is not reported, and OpenBot's own still is", async () => {
  installAppErrorReporting();
  const page = window.location.href;
  const injected = new TypeError(
    "Failed to set the 'textContent' property on 'HTMLScriptElement': This document requires 'TrustedScript' assignment and the 'default' policy failed to execute.",
  );
  injected.stack = `TypeError: ${injected.message}\n    at <anonymous>:6:15\n    at <anonymous>:3:74`;
  throwAtWindow(injected, page, 6, 15);
  // The same, with no address for where it was thrown.
  const bare = new TypeError(
    "Failed to set the 'text' property on 'HTMLScriptElement': This document requires 'TrustedScript' assignment.",
  );
  bare.stack = `TypeError: ${bare.message}\n    at HTMLDocument.<anonymous> (<anonymous>:2:9)`;
  rejectUnhandled(bare);

  // OpenBot's own, from its own file, with a built-in frame the engine names `<anonymous>`: told.
  const ownFile = new URL("/assets/main-VCXs9O19.js", page).href;
  const own = new TypeError(
    "Failed to set the 'textContent' property on 'HTMLScriptElement': This document requires 'TrustedScript' assignment.",
  );
  own.stack = `TypeError: ${own.message}\n    at Array.forEach (<anonymous>)\n    at draw (${ownFile}:166:50998)`;
  throwAtWindow(own, ownFile, 166, 50998);
  // And one whose only line is the page's own markup, with no code from a string: told, as before.
  const markup = new TypeError("x is not a function");
  markup.stack = `TypeError: x is not a function\n    at ${page}:1:96`;
  throwAtWindow(markup, page, 1, 96);

  await waitFor(() => expect(reports).toHaveLength(2));
  await settleReactWork();
  expect(reports.map((report) => report.body.message)).toEqual([
    own.message,
    "x is not a function",
  ]);
});

/**
 * FOUND ON OPENBOT 1.2.18, 11 December 2026: the browser's own messages, with no stack, reported as
 * OpenBot's errors from Chrome, Edge and Safari, beside two extensions' (a wallet's, and one making a
 * Trusted Types policy of its own). The browser's noise is left out as Sentry leaves it out by
 * default; the extensions' by where they were thrown. Each as the browser hands it to the page.
 */
test("the browser's own noise and these extensions' errors are not reported, and OpenBot's own still are", async () => {
  installAppErrorReporting();
  const page = window.location.href;
  // A resize that took more than a frame to settle: the browser fires a bare message, no error.
  window.dispatchEvent(
    new ErrorEvent("error", {
      message: "ResizeObserver loop completed with undelivered notifications.",
    }),
  );
  // An error in another origin's script, of which the browser tells nothing.
  window.dispatchEvent(new ErrorEvent("error", { message: "Script error." }));
  // A wallet extension's script in the page, with nothing to connect to.
  const wallet = "chrome-extension://nkbihfbeogaeaoehlefnkodbefgpgknn";
  const metamask = new Error("Failed to connect to MetaMask");
  metamask.stack = `Error: ${metamask.message}\n    at Object.connect (${wallet}/scripts/inpage.js:9:5362)`;
  rejectUnhandled(metamask);
  // An extension making a Trusted Types policy of its own, which the page's rule refuses.
  const extension = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
  const policy = new TypeError(
    `Failed to execute 'createPolicy' on 'TrustedTypePolicyFactory': Policy "QB_Executor_Policy" disallowed.`,
  );
  policy.stack = `TypeError: ${policy.message}\n    at ${extension}/executor.js:1:2268\n    at ${extension}/executor.js:1:2676`;
  throwAtWindow(policy, `${extension}/executor.js`, 1, 2268);

  // OpenBot's own error, from its own file, still told: noise is known by its words alone.
  const ownFile = new URL("/assets/mermaid-HWGCJPDP-D_njsHuy.js", page).href;
  const own = new TypeError("Failed to fetch");
  own.stack = `TypeError: ${own.message}\n    at load (${ownFile}:3:120)`;
  throwAtWindow(own, ownFile, 3, 120);

  await waitFor(() => expect(reports).toHaveLength(1));
  await settleReactWork();
  expect(reports.map((report) => report.body.message)).toEqual([
    "Failed to fetch",
  ]);
});

test("the app's error screen is the reporting one", () => {
  expect(appRouter.options.defaultErrorComponent).toBe(ReportedErrorComponent);
});

test("a screen that throws shows the error screen and sends one report, through the server", async () => {
  const quiet = spyOn(console, "error").mockImplementation(() => {});
  try {
    const view = renderBrokenScreen(
      "Cannot read properties of undefined (reading 'title')",
    );
    await waitFor(() =>
      expect(
        view.getByRole("heading", { name: "This page couldn't be shown" }),
      ).toBeTruthy(),
    );
    await waitFor(() => expect(reports).toHaveLength(1));
    await settleReactWork();
    expect(reports).toHaveLength(1);
    const [report] = reports;
    expect(report?.url).toBe(APP_ERRORS);
    expect(report?.keepalive).toBe(true);
    expect(report?.key).toBeTruthy();
    expect(report?.body).toMatchObject({
      source: "error_boundary",
      type: "TypeError",
      message: "Cannot read properties of undefined (reading 'title')",
      surface: "web",
    });
    expect(String(report?.body.stack)).toContain("TypeError");
  } finally {
    quiet.mockRestore();
  }
});

test("an error the page throws and a promise nobody handled are each reported once", async () => {
  installAppErrorReporting();
  installAppErrorReporting();
  const thrown = new RangeError("the page threw");
  window.dispatchEvent(
    new ErrorEvent("error", { error: thrown, message: thrown.message }),
  );
  window.dispatchEvent(
    new ErrorEvent("error", { error: thrown, message: thrown.message }),
  );
  const rejection = new Event("unhandledrejection") as Event & {
    reason: unknown;
  };
  rejection.reason = new Error("nobody handled this");
  window.dispatchEvent(rejection);
  await waitFor(() => expect(reports).toHaveLength(2));
  expect(reports.map((report) => report.body.source)).toEqual([
    "window_error",
    "unhandled_rejection",
  ]);
  expect(reports.every((report) => report.url === APP_ERRORS)).toBe(true);
});

function rejectUnhandled(reason: unknown) {
  const rejection = new Event("unhandledrejection") as Event & {
    reason: unknown;
  };
  rejection.reason = reason;
  window.dispatchEvent(rejection);
}

test("before the person's organization is known, an error is still reported, naming no organization", async () => {
  installAppErrorReporting();
  setCurrentOrganization(undefined);
  const thrown = new TypeError("while signing in");
  window.dispatchEvent(
    new ErrorEvent("error", { error: thrown, message: thrown.message }),
  );
  rejectUnhandled(new Error("the sign-in answer never came"));
  await waitFor(() => expect(reports).toHaveLength(2));
  await settleReactWork();
  expect(reports).toHaveLength(2);
  expect(reports.map((report) => report.url)).toEqual([
    SIGNED_OUT_APP_ERRORS,
    SIGNED_OUT_APP_ERRORS,
  ]);
  expect(reports.every((report) => report.keepalive === true)).toBe(true);
  expect(reports.every((report) => Boolean(report.key))).toBe(true);
  expect(reports[0]?.body).toMatchObject({
    source: "window_error",
    type: "TypeError",
    message: "while signing in",
    surface: "web",
  });
  expect(reports[1]?.body).toMatchObject({
    source: "unhandled_rejection",
    type: "Error",
    message: "the sign-in answer never came",
    surface: "web",
  });
});

test("signed in or not, the same error is sent once and a page sends at most ten", async () => {
  installAppErrorReporting();
  setCurrentOrganization(undefined);
  const thrown = new Error("thrown before and after signing in");
  window.dispatchEvent(
    new ErrorEvent("error", { error: thrown, message: thrown.message }),
  );
  setCurrentOrganization("default");
  window.dispatchEvent(
    new ErrorEvent("error", { error: thrown, message: thrown.message }),
  );
  rejectUnhandled(thrown);
  await waitFor(() => expect(reports).toHaveLength(1));
  expect(reports[0]?.url).toBe(SIGNED_OUT_APP_ERRORS);

  // Twelve more, each different, half before the organization is known and half after.
  for (let index = 0; index < 12; index += 1) {
    setCurrentOrganization(index % 2 === 0 ? undefined : "default");
    rejectUnhandled(new Error(`different error ${index}`));
  }
  await waitFor(() => expect(reports).toHaveLength(10));
  await settleReactWork();
  expect(reports).toHaveLength(10);
  expect(reports.filter((report) => report.url === APP_ERRORS)).toHaveLength(4);
  expect(
    reports.filter((report) => report.url === SIGNED_OUT_APP_ERRORS),
  ).toHaveLength(6);
});

/*
 * SEEN IN REAL USE: a tab open for hours said "your message wasn't sent" and OpenBot held no
 * record of it. A send that never left is a count, not a crash heard once: each one is sent, the same
 * reason again included, after the page's ten errors are spent, under a bound of its own.
 */
test("every send that never left is reported, the same reason again and after the page's ten errors", async () => {
  installAppErrorReporting();
  setCurrentOrganization("default");
  for (let index = 0; index < 12; index += 1)
    rejectUnhandled(new Error(`different error ${index}`));
  await waitFor(() => expect(reports).toHaveLength(10));
  reports = [];
  recordNeverLeft("earlier_page_lost");
  recordNeverLeft("earlier_page_lost");
  recordNeverLeft("join_timeout");
  await waitFor(() => expect(reports).toHaveLength(3));
  expect(reports.map((report) => report.body.source)).toEqual([
    "message_not_sent",
    "message_not_sent",
    "message_not_sent",
  ]);
  expect(reports.map((report) => report.body.message)).toEqual([
    "earlier_page_lost",
    "earlier_page_lost",
    "join_timeout",
  ]);
  // Still bounded: a loop can't flood OpenBot.
  for (let index = 0; index < 60; index += 1) recordNeverLeft("join_timeout");
  await settleReactWork();
  await waitFor(() => expect(reports).toHaveLength(50));
  await settleReactWork();
  expect(reports).toHaveLength(50);
});
