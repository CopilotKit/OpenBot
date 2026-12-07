import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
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

test("a stack's addresses are read as Chromium and WebKit write them, top first", () => {
  // Cloudflare's refusal on OpenBot Cloud, 3 December 2026, as each engine wrote it.
  expect(
    stackFiles(
      "TypeError: This document requires 'TrustedHTML' assignment.\n    at HTMLDocument.c (https://my.open.bot/sign:291:154)",
    ),
  ).toEqual(["https://my.open.bot/sign"]);
  expect(stackFiles("c@https://my.open.bot/sign:291:145")).toEqual([
    "https://my.open.bot/sign",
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
