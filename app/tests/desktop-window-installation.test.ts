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
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { getRecordDesktopInstallationMockHandler } from "@/lib/api/generated/product-events/product-events.msw";
import { RecordDesktopInstallationBody } from "@/lib/api/generated/product-events/product-events.zod";
import {
  RENEWAL_REQUIRED,
  renewalDeps,
  SIGN_IN_HEADER,
} from "@/lib/auth/renewal";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import fixture from "./fixtures/desktop-window-signed-in-address.json";

/**
 * The window's page telling OpenBot Cloud which OpenBot Desktop installation signed in
 * (`recordDesktopInstallation`), from the id Desktop puts in the hand-off fragment.
 *
 * Across both boundaries, neither side mocked: the addresses are the ones Desktop's own
 * `signed_in_address` builds (fixtures/desktop-window-signed-in-address.json, which a Desktop test
 * holds it to), read by the page's own `takeWindowSignIn`; and the report goes out through the
 * generated client to the handler generated from the shared spec, its body checked against the
 * spec's strict schema.
 */

type Sent = {
  body: unknown;
  idempotencyKey: string | null;
  keepalive: boolean;
  organization: string | null;
};

let recorded: Sent[] = [];
/** `keepalive` as the page handed it to fetch, per report: msw's Request does not carry it here. */
let keepalives: (boolean | undefined)[] = [];
let trades: number[] = [];
let tradeAnswers: number[] = [];
let recordAnswer: number | "network" | "renewal" = 204;
/** While set, the trade's answer waits for it. */
let tradeHeld: Promise<void> | null = null;
/** A trade answer that is no answer at all: the request fails. */
const NO_ANSWER = -1;

const server = setupServer(
  http.post("*/api/auth/window/session", async () => {
    if (tradeHeld) await tradeHeld;
    const status =
      tradeAnswers.length > 1 ? tradeAnswers.shift() : tradeAnswers[0];
    trades.push(status ?? 200);
    if (status === NO_ANSWER) return HttpResponse.error();
    return status === undefined || status === 200
      ? HttpResponse.json({ ok: true })
      : HttpResponse.json({ error: "no" }, { status });
  }),
  getRecordDesktopInstallationMockHandler(async ({ request }) => {
    recorded.push({
      body: await request.clone().json(),
      idempotencyKey: request.headers.get("Idempotency-Key"),
      keepalive: keepalives.at(-1) === true,
      organization: request.headers.get("OpenBot-Organization"),
    });
    if (recordAnswer === "network") throw HttpResponse.error();
    if (recordAnswer === "renewal")
      throw HttpResponse.json(
        {
          status: 401,
          title: "Sign in again",
          type: "about:blank",
          code: RENEWAL_REQUIRED,
        },
        { status: 401, headers: { [SIGN_IN_HEADER]: "/sign" } },
      );
    if (recordAnswer !== 204)
      throw HttpResponse.json(
        { status: recordAnswer, title: "no", type: "about:blank" },
        { status: recordAnswer },
      );
  }),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "https://my.open.bot/" });
  server.listen({ onUnhandledRequest: "error" });
  const sendOn = globalThis.fetch;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("/api/v2/people/me/desktop-installations"))
      keepalives.push(init?.keepalive);
    return sendOn(input, init);
  }) as typeof fetch;
});
afterEach(() => {
  recorded = [];
  keepalives = [];
  trades = [];
  tradeAnswers = [];
  recordAnswer = 204;
  tradeHeld = null;
  server.resetHandlers();
});
afterAll(async () => {
  server.close();
  await GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

let fresh = 0;
/** The page's module as a new page loads it: `finishWindowSignIn` runs once per page. */
async function newPage(address: string) {
  window.history.replaceState(null, "", address);
  fresh += 1;
  const page = (await import(
    `../src/lib/auth/window-session.ts?page=${fresh}`
  )) as typeof import("../src/lib/auth/window-session");
  const went: string[] = [];
  page.windowSessionDeps.go = (path: string) => {
    went.push(path);
  };
  return { page, went };
}

/** Until the fire-and-forget report has been answered (or `n` of them). */
async function settled(n = 1) {
  for (let i = 0; i < 100 && recorded.length < n; i += 1)
    await new Promise((resolve) => setTimeout(resolve, 5));
  await new Promise((resolve) => setTimeout(resolve, 20));
}

const withoutFragment = (address: string) => address.split("#")[0];

describe("the hand-off address Desktop builds", () => {
  test("with the id: the page reads it with the code, and takes the whole fragment off the address", async () => {
    const { page } = await newPage(fixture.with_id);
    const taken = page.takeWindowSignIn();
    expect(taken).toEqual({
      code: fixture.code,
      codeVerifier: fixture.code_verifier,
      // Desktop's `next` (`/c/a b?x=1&y=2`), the same path and query, as the address spells it.
      next: "/c/a%20b?x=1&y=2",
      installationId: fixture.installation_id,
    });
    expect(window.location.hash).toBe("");
    expect(window.location.href).toBe(withoutFragment(fixture.with_id));
  });

  test("without it (another OpenBot than Cloud, usage data off, an older Desktop): no id", async () => {
    const { page } = await newPage(fixture.without_id);
    expect(page.takeWindowSignIn().installationId).toBeNull();
  });

  test("the key is the one Desktop writes", async () => {
    const { page } = await newPage(fixture.with_id);
    expect(page.INSTALLATION_ID_KEY).toBe("installation_id");
    expect(new URL(fixture.with_id).hash).toContain(
      `&${page.INSTALLATION_ID_KEY}=${fixture.installation_id}`,
    );
  });

  test("anything but a random (version 4) UUID is no id", async () => {
    for (const id of [
      "",
      "not-an-id",
      // Version 1 carries a time and a hardware address: never taken.
      "6ba7b810-9dad-11d1-80b4-00c04fd430c8",
      `${fixture.installation_id}x`,
      `${fixture.installation_id.slice(0, -1)}`,
    ]) {
      const { page } = await newPage(
        `https://my.open.bot/desktop/signed-in#code=c&code_verifier=v&next=%2F&installation_id=${encodeURIComponent(id)}`,
      );
      expect(page.takeWindowSignIn().installationId).toBeNull();
    }
    const upper = fixture.installation_id.toUpperCase();
    const { page } = await newPage(
      `https://my.open.bot/desktop/signed-in#code=c&code_verifier=v&next=%2F&installation_id=${upper}`,
    );
    expect(page.takeWindowSignIn().installationId).toBe(upper);
  });

  test("the id twice is no id, even the same one twice: the code is still read", async () => {
    const other = "0b6e2d4f-1c88-4c7d-9a35-3f2c9a648e1b";
    for (const extra of [other, fixture.installation_id]) {
      const { page } = await newPage(
        `${fixture.with_id}&installation_id=${extra}`,
      );
      const taken = page.takeWindowSignIn();
      expect(taken.installationId).toBeNull();
      expect(taken.code).toBe(fixture.code);
      expect(window.location.hash).toBe("");
    }
  });
});

describe("once the code is traded", () => {
  test("the page records the installation once, exactly as the spec takes it, and goes on", async () => {
    const { page, went } = await newPage(fixture.with_id);
    expect(await page.finishWindowSignIn()).toEqual({ signedIn: true });
    await settled();
    expect(trades).toEqual([200]);
    expect(recorded).toHaveLength(1);
    const [sent] = recorded;
    expect(sent.body).toEqual({ installationId: fixture.installation_id });
    expect(RecordDesktopInstallationBody.strict().parse(sent.body)).toEqual({
      installationId: fixture.installation_id,
    });
    expect(sent.idempotencyKey).toMatch(/^[0-9a-f]{32}$/);
    // So it still leaves as the window goes on to `next`.
    expect(sent.keepalive).toBe(true);
    // An installation is the person's: the request names no organization.
    expect(sent.organization).toBeNull();
    expect(went).toHaveLength(1);
  });

  test("nothing is recorded while the trade is still waiting for its answer", async () => {
    let answer = () => {};
    tradeHeld = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const { page, went } = await newPage(fixture.with_id);
    const finished = page.finishWindowSignIn();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(recorded).toEqual([]);
    expect(went).toEqual([]);
    answer();
    expect(await finished).toEqual({ signedIn: true });
    await settled();
    expect(trades).toEqual([200]);
    expect(recorded).toHaveLength(1);
  });

  test("drawn twice, the page trades once and records once", async () => {
    const { page } = await newPage(fixture.with_id);
    await Promise.all([page.finishWindowSignIn(), page.finishWindowSignIn()]);
    await page.finishWindowSignIn();
    await settled();
    expect(trades).toEqual([200]);
    expect(recorded).toHaveLength(1);
  });

  test("refused once for where it came from (403), then traded: recorded once", async () => {
    tradeAnswers = [403, 200];
    const { page } = await newPage(fixture.with_id);
    expect(await page.finishWindowSignIn()).toEqual({ signedIn: true });
    await settled();
    expect(trades).toEqual([403, 200]);
    expect(recorded).toHaveLength(1);
  });

  test("no id in the fragment: nothing recorded, the window still goes on", async () => {
    const { page, went } = await newPage(fixture.without_id);
    expect(await page.finishWindowSignIn()).toEqual({ signedIn: true });
    await settled(0);
    expect(recorded).toEqual([]);
    expect(went).toHaveLength(1);
  });

  // A 200 is a success the operation never gives (it answers 204): not recorded, and said so.
  for (const answer of [200, 404, 401, 429, 500, "network"] as const)
    test(`the report answered ${answer}: the window goes on, the refusal is logged without the id, no retry`, async () => {
      recordAnswer = answer;
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        const { page, went } = await newPage(fixture.with_id);
        expect(await page.finishWindowSignIn()).toEqual({ signedIn: true });
        await settled();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(recorded).toHaveLength(1);
        expect(went).toHaveLength(1);
        const logged = JSON.stringify(warn.mock.calls);
        expect(logged).not.toContain(fixture.installation_id);
        if (answer !== "network") expect(logged).toContain(String(answer));
      } finally {
        warn.mockRestore();
      }
    });
});

test("the report answered 401 asking for the hosted sign-in to be renewed: no renewal, nothing kept to send again", async () => {
  recordAnswer = "renewal";
  const navigated: string[] = [];
  const opened: string[] = [];
  const { navigate, openInBrowser } = renewalDeps;
  renewalDeps.navigate = (address) => {
    navigated.push(address);
  };
  renewalDeps.openInBrowser = async (address) => {
    opened.push(address);
    return true;
  };
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  try {
    window.sessionStorage.clear();
    const { page, went } = await newPage(fixture.with_id);
    expect(await page.finishWindowSignIn()).toEqual({ signedIn: true });
    await settled();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(recorded).toHaveLength(1);
    expect(went).toHaveLength(1);
    expect(navigated).toEqual([]);
    expect(opened).toEqual([]);
    expect(window.sessionStorage.length).toBe(0);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain("401");
    expect(logged).not.toContain(fixture.installation_id);
  } finally {
    warn.mockRestore();
    renewalDeps.navigate = navigate;
    renewalDeps.openInBrowser = openInBrowser;
    window.sessionStorage.clear();
  }
});

describe("a trade that fails records nothing", () => {
  for (const [status, reason] of [
    [400, "invalid_code"],
    // Refused for where it came from twice: the second 403 is the answer.
    [403, "refused"],
    [500, "refused"],
    [NO_ANSWER, "unreachable"],
  ] as const)
    test(`${status}: ${reason}`, async () => {
      tradeAnswers = [status];
      const { page, went } = await newPage(fixture.with_id);
      expect(await page.finishWindowSignIn()).toEqual({
        signedIn: false,
        reason,
      });
      await settled(0);
      expect(recorded).toEqual([]);
      expect(went).toEqual([]);
    });

  test("no code in the fragment", async () => {
    const { page } = await newPage(
      `https://my.open.bot/desktop/signed-in#installation_id=${fixture.installation_id}`,
    );
    expect(await page.finishWindowSignIn()).toEqual({
      signedIn: false,
      reason: "invalid_code",
    });
    await settled(0);
    expect(trades).toEqual([]);
    expect(recorded).toEqual([]);
  });
});
