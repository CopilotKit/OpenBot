import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render } from "@testing-library/react";
import { HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { createElement, StrictMode } from "react";
import { AppOpenedReport } from "@/components/auth/app-opened";
import { getRecordAppOpenMockHandler } from "@/lib/api/generated/product-events/product-events.msw";
import { RecordAppOpenHeader } from "@/lib/api/generated/product-events/product-events.zod";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";

/**
 * That the person opened the signed-in app (`recordAppOpen`), sent once per load of the page.
 *
 * Through the page's own module and the generated client, to the handler generated from the shared
 * spec: neither side stood in for. Inside OpenBot Desktop the window is a stand-in for Tauri's own
 * IPC (`__TAURI_INTERNALS__`), answering the `usage_data` command as Desktop does.
 */

type Sent = {
  body: string;
  idempotencyKey: string | null;
  keepalive: boolean;
  organization: string | null;
  client: string | null;
  cookie: string | null;
  url: string;
};

let recorded: Sent[] = [];
let keepalives: (boolean | undefined)[] = [];
let answer: number | "network" = 204;

const server = setupServer(
  getRecordAppOpenMockHandler(async ({ request }) => {
    recorded.push({
      body: await request.clone().text(),
      idempotencyKey: request.headers.get("Idempotency-Key"),
      keepalive: keepalives.at(-1) === true,
      organization: request.headers.get("OpenBot-Organization"),
      client: request.headers.get("OpenBot-Client"),
      cookie: request.headers.get("cookie"),
      url: request.url,
    });
    if (answer === "network") throw HttpResponse.error();
    if (answer !== 204)
      throw HttpResponse.json(
        { status: answer, title: "no", type: "about:blank" },
        { status: answer },
      );
  }),
);

type Ipc = {
  invoke: (command: string, args?: unknown) => Promise<unknown>;
  transformCallback: () => number;
};
const shell = () => window as unknown as { __TAURI_INTERNALS__?: Ipc };
let asked: string[] = [];
/** Stand in for OpenBot Desktop's window, its `usage_data` answering `answerWith`. */
function inDesktop(answerWith: () => Promise<unknown>) {
  shell().__TAURI_INTERNALS__ = {
    invoke: async (command) => {
      asked.push(command);
      return answerWith();
    },
    transformCallback: () => 0,
  };
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "https://my.open.bot/" });
  server.listen({ onUnhandledRequest: "error" });
  const sendOn = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("/api/v2/people/me/app-opens"))
      keepalives.push(init?.keepalive);
    return sendOn(input, init);
  }) as typeof fetch;
});
afterEach(() => {
  recorded = [];
  keepalives = [];
  asked = [];
  answer = 204;
  delete shell().__TAURI_INTERNALS__;
  server.resetHandlers();
});
afterAll(async () => {
  server.close();
  await GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

let fresh = 0;
/** The module as a new page load has it: once per page. */
async function newPage() {
  fresh += 1;
  return (await import(
    `../src/lib/app-opened.ts?page=${fresh}`
  )) as typeof import("../src/lib/app-opened");
}

async function settled(n = 1) {
  for (let i = 0; i < 100 && recorded.length < n; i += 1)
    await new Promise((resolve) => setTimeout(resolve, 5));
  await new Promise((resolve) => setTimeout(resolve, 20));
}

describe("the signed-in app opened in the browser", () => {
  test("drawn with the session it already had: one report, exactly as the spec takes it, naming nobody", async () => {
    // The signed-in app is drawn twice in one load (React's strict effects, a remount): one report.
    const tree = createElement(
      StrictMode,
      null,
      createElement(AppOpenedReport),
    );
    render(tree);
    render(tree);
    await settled();
    await new Promise((resolve) => setTimeout(resolve, 50));
    cleanup();
    expect(recorded).toHaveLength(1);
    const [sent] = recorded;
    expect(new URL(sent.url).pathname).toBe("/api/v2/people/me/app-opens");
    // No body: OpenBot reads the app from OpenBot-Client and the person from the session.
    expect(sent.body).toBe("");
    expect(sent.client).toMatch(/^web\//);
    expect(sent.idempotencyKey).toMatch(/^[0-9a-f]{32}$/);
    expect(
      RecordAppOpenHeader.parse({ "Idempotency-Key": sent.idempotencyKey }),
    ).toBeTruthy();
    expect(sent.keepalive).toBe(true);
    // An app open is the person's: no organization named.
    expect(sent.organization).toBeNull();
    // Nothing about the person beside the session that signs the request.
    const said = JSON.stringify({ ...sent, idempotencyKey: undefined });
    expect(said).not.toMatch(/@|email|name/i);
  });

  test("asked twice in one load, sent once; a new load sends again", async () => {
    const page = await newPage();
    await Promise.all([page.recordAppOpened(), page.recordAppOpened()]);
    await page.recordAppOpened();
    await settled();
    expect(recorded).toHaveLength(1);
    const next = await newPage();
    await next.recordAppOpened();
    await settled(2);
    expect(recorded).toHaveLength(2);
    expect(recorded[0].idempotencyKey).not.toBe(recorded[1].idempotencyKey);
  });

  for (const status of [200, 404, 401, 429, 500, "network"] as const)
    test(`answered ${status}: never throws, logs the status alone, no retry`, async () => {
      answer = status;
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        const page = await newPage();
        await page.recordAppOpened();
        await settled();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(recorded).toHaveLength(1);
        if (status !== "network")
          expect(JSON.stringify(warn.mock.calls)).toContain(String(status));
      } finally {
        warn.mockRestore();
      }
    });
});

describe("inside OpenBot Desktop's window", () => {
  test("Share usage data on: sent", async () => {
    inDesktop(async () => ({ shared: true, offByEnvironment: false }));
    const page = await newPage();
    await page.recordAppOpened();
    await settled();
    expect(asked).toEqual(["plugin:openbot-desktop|usage_data"]);
    expect(recorded).toHaveLength(1);
  });

  test("Share usage data off: nothing sent", async () => {
    inDesktop(async () => ({ shared: false, offByEnvironment: false }));
    const page = await newPage();
    await page.recordAppOpened();
    await settled(0);
    expect(asked).toEqual(["plugin:openbot-desktop|usage_data"]);
    expect(recorded).toEqual([]);
  });

  test("off by the environment: nothing sent", async () => {
    inDesktop(async () => ({ shared: false, offByEnvironment: true }));
    const page = await newPage();
    await page.recordAppOpened();
    await settled(0);
    expect(recorded).toEqual([]);
  });

  test("a Desktop that refuses the question (an older one): nothing sent", async () => {
    inDesktop(async () => {
      throw "openbot-desktop.usage_data not allowed. Command not found";
    });
    const page = await newPage();
    await page.recordAppOpened();
    await settled(0);
    expect(recorded).toEqual([]);
  });
});
