import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient } from "@tanstack/react-query";
import { configureEmbed, resetEmbedForTests } from "@/lib/embed/config";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { confirmOnReturn } from "@/lib/plugins/confirm-on-return";
import {
  createConsentTab,
  resetConsentTabsForTests,
} from "@/lib/plugins/consent-tab";
import { authorizeActionMutationOptions } from "@/lib/plugins/grants";
import { connectAccountMutationOptions } from "@/lib/plugins/mutations";

/**
 * Embedded in another app's page, OpenBot opens an app's sign-in in a window of its own and asks
 * the vendor to send the person back to a page that closes it (`returnTo: window`), so the host page
 * stays where it is. Before this, the sign-in took over the host page, and the vendor sent the
 * person to OpenBot's public address, where somebody signed in through the host has no session: a
 * sign-in screen, out of the app they were using.
 */

beforeAll(() => GlobalRegistrator.register());
afterAll(() => GlobalRegistrator.unregister());

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  resetEmbedForTests();
  resetConsentTabsForTests();
});

const getAssertion = async () => "assertion";
const START = "https://vendor.example.com/authorize?state=s";

/**
 * A server that offers (or not) `windowConnections`, recording each connect and authorize body.
 * `perAction`: its apps are authorized action by action (Arcade), whose verifier needs a session.
 */
function server(offersWindow: boolean, perAction = false) {
  const bodies: { path: string; body: Record<string, unknown> }[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      typeof input === "string" || input instanceof URL ? input : input.url,
      "https://openbot.example.com",
    );
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    if (url.pathname.endsWith("/deployment"))
      return json({
        generativeUi: false,
        selfHostBanner: false,
        localEvaluation: false,
        edition: "team",
        ...(offersWindow ? { windowConnections: true } : {}),
      });
    if (url.pathname.endsWith("/app-setup"))
      return json({ authorizesPerAction: perAction });
    if (init?.method === "POST") {
      bodies.push({
        path: url.pathname,
        body: JSON.parse(String(init.body ?? "{}")),
      });
      if (url.pathname.includes("/authorize"))
        return json({ authorizationUrl: START });
      return json({ next: "consent", authorizationUrl: START });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return bodies;
}

function embed() {
  configureEmbed({ apiBaseUrl: "https://openbot.example.com", getAssertion });
}

/** A press made on the host page: the consent tab claimed on the click, as a screen claims it. */
function pressed() {
  createConsentTab({ embedded: () => true, ...fakeWindow() }).claim();
}

async function connect(returnTo: "settings" | "admin", shared = false) {
  setCurrentOrganization("default");
  const options = connectAccountMutationOptions(returnTo, shared);
  const client = new QueryClient();
  return options.mutationFn?.("gmail", { client, meta: undefined });
}

test("embedded, and offered, a connect asks to come back to a page that closes its window", async () => {
  const bodies = server(true);
  embed();
  pressed();
  await connect("settings");
  expect(bodies.at(-1)?.body.returnTo).toBe("window");
});

test("embedded, an administrator's connect of an app's shared account comes back the same way", async () => {
  const bodies = server(true);
  embed();
  pressed();
  await connect("admin", true);
  expect(bodies.at(-1)?.body.returnTo).toBe("window");
});

test("embedded, an action's consent comes back the same way", async () => {
  const bodies = server(true);
  embed();
  pressed();
  setCurrentOrganization("default");
  const options = authorizeActionMutationOptions("settings");
  await options.mutationFn?.(
    { serverId: "gmail", action: "send" },
    { client: new QueryClient(), meta: undefined },
  );
  expect(bodies.at(-1)?.body.returnTo).toBe("window");
});

test("not embedded, a connect comes back to OpenBot's own pages as before", async () => {
  const bodies = server(true);
  await connect("settings");
  expect(bodies.at(-1)?.body.returnTo).toBe("connections");
  await connect("admin");
  expect(bodies.at(-1)?.body.returnTo).toBe("apps");
});

test("embedded, against a server that doesn't offer it, a connect never sends window", async () => {
  const bodies = server(false);
  embed();
  pressed();
  await connect("settings");
  expect(bodies.at(-1)?.body.returnTo).toBe("connections");
});

/*
 * WITH NO TAB HELD, THE PAGE THE SIGN-IN COMES BACK TO MUST BE ONE IT CAN USE. A press whose tab the
 * browser blocked, or a connect a page started by itself, opens the sign-in in the host page; a page
 * that closes its tab can't close that one, so it would strand the person there.
 */
test("embedded, with no tab held, a connect comes back to OpenBot's own pages as before", async () => {
  const bodies = server(true);
  embed();
  await connect("settings");
  expect(bodies.at(-1)?.body.returnTo).toBe("connections");
  createConsentTab({ embedded: () => true, ...fakeWindow(true) }).claim();
  await connect("settings");
  expect(bodies.at(-1)?.body.returnTo).toBe("connections");
});

// Their consent ends at OpenBot's verifier, which needs the person's session: not in a tab of its own.
test("embedded, where apps are authorized action by action, a connect never sends window", async () => {
  const bodies = server(true, true);
  embed();
  pressed();
  await connect("settings");
  expect(bodies.at(-1)?.body.returnTo).toBe("connections");
});

/** A stand-in window: what it was told to open, and the tabs it handed out. */
function fakeWindow(blocked = false) {
  const opened: { url: string; tab: FakeTab }[] = [];
  const page = { href: "https://host.example.com/apps" };
  return {
    opened,
    page,
    open: (url: string) => {
      if (blocked) return null;
      const tab = new FakeTab(url);
      opened.push({ url, tab });
      return tab as unknown as Window;
    },
    navigate: (url: string) => {
      page.href = url;
    },
  };
}

class FakeTab {
  closed = false;
  opener: unknown = "host";
  replacedWith: string | null = null;
  constructor(public url: string) {}
  location = { replace: (url: string) => (this.replacedWith = url) };
  close() {
    this.closed = true;
  }
}

test("embedded, the consent tab is claimed on the click and sent to the sign-in, and the host page stays", () => {
  const win = fakeWindow();
  const consent = createConsentTab({ embedded: () => true, ...win });
  consent.claim();
  expect(win.opened).toHaveLength(1);
  expect(win.opened[0]?.url).toBe("");
  // The sign-in's window can't reach back into the host page.
  expect(win.opened[0]?.tab.opener).toBeNull();
  consent.go(START);
  expect(win.opened[0]?.tab.replacedWith).toBe(START);
  expect(win.page.href).toBe("https://host.example.com/apps");
});

test("embedded, a sign-in with no tab claimed opens one of its own, and the host page stays", () => {
  const win = fakeWindow();
  const consent = createConsentTab({ embedded: () => true, ...win });
  consent.go(START);
  expect(win.opened.map((o) => o.url)).toEqual([START]);
  expect(win.page.href).toBe("https://host.example.com/apps");
});

test("embedded, a claimed tab is closed when the press is refused or needs no sign-in", () => {
  const win = fakeWindow();
  const consent = createConsentTab({ embedded: () => true, ...win });
  consent.claim();
  consent.drop();
  expect(win.opened[0]?.tab.closed).toBe(true);
});

test("embedded, a claimed tab the person closed before the sign-in opens a new one, and never the host page", () => {
  const win = fakeWindow();
  const consent = createConsentTab({ embedded: () => true, ...win });
  consent.claim();
  const first = win.opened[0]?.tab;
  if (first) first.closed = true;
  consent.go(START);
  expect(win.opened.map((o) => o.url)).toEqual(["", START]);
  expect(win.page.href).toBe("https://host.example.com/apps");
});

test("embedded and blocked, the sign-in still opens, in the host page, as before", () => {
  const win = fakeWindow(true);
  const consent = createConsentTab({ embedded: () => true, ...win });
  consent.claim();
  consent.go(START);
  expect(win.page.href).toBe(START);
});

test("not embedded, nothing is claimed and the page goes to the sign-in as before", () => {
  const win = fakeWindow();
  const consent = createConsentTab({ embedded: () => false, ...win });
  consent.claim();
  expect(win.opened).toHaveLength(0);
  consent.go(START);
  expect(win.page.href).toBe(START);
});

/*
 * Every screen that sends a person to an app's sign-in goes through the consent tab, so a new one
 * can't take over the host page again. A scan, as relative-api-paths.test.ts scans for addresses.
 */
const SRC = join(import.meta.dir, "..", "src");
const CONSENT_SCREENS = [
  "components/connections/add-server-page.tsx",
  "components/manage/plugin-page.tsx",
  "components/plugins/brokered-account-row.tsx",
  "components/plugins/grant-list.tsx",
  "lib/connections/connect-app.ts",
  "routes/_authed/_app/connections.$key.tsx",
];
const LEAVES_FOR_CONSENT =
  /window\.location\.href\s*=\s*(?:start\.authorizationUrl|authorizationUrl|handoff\.url)\b/;

test("no screen sends its own page to an app's sign-in", () => {
  for (const file of CONSENT_SCREENS) {
    const source = readFileSync(join(SRC, file), "utf8");
    expect({ file, leaves: LEAVES_FOR_CONSENT.test(source) }).toEqual({
      file,
      leaves: false,
    });
  }
});

/*
 * THE CONFIRM WAITS FOR THE ANSWER IT IS WAITING FOR. Embedded, the person may come back to the host
 * page before they finish in the sign-in's tab; that return asked too early, and the account the
 * vendor holds was never recorded once they did finish. So a confirm that hears "not yet" asks again
 * the next time the page has the focus, and stops once it hears "connected".
 */
test("embedded, a confirm that is too early asks again at the next return, and stops once connected", async () => {
  server(true);
  embed();
  setCurrentOrganization("default");
  const answers = [{ connected: false }, { connected: true }];
  let asked = 0;
  confirmOnReturn(new QueryClient(), "gmail", async () => {
    asked++;
    return answers.shift() ?? { connected: true };
  });
  const comeBack = async () => {
    window.dispatchEvent(new Event("focus"));
    await new Promise((resolve) => setTimeout(resolve, 20));
  };
  await comeBack();
  expect(asked).toBe(1);
  await comeBack();
  expect(asked).toBe(2);
  await comeBack();
  expect(asked).toBe(2);
});
