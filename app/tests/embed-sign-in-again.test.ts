import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { waitUntil } from "../../tests/support/wait-until";
import { accountDeletionDeps } from "../src/lib/account-deletion/being-deleted";
import {
  renewHostedSignIn,
  renewalDeps,
  settleRenewal,
} from "../src/lib/auth/renewal";
import { configureEmbed, resetEmbedForTests } from "../src/lib/embed/config";
import { EMBED_SIGNED_OUT } from "../src/lib/embed/session";

/**
 * Asked to sign in again (an account deletion that needs it, a hosted sign-in that ran out), the
 * app never sends the host page away when it is embedded: it shows the signed-out page instead.
 */
beforeAll(() => GlobalRegistrator.register({ url: "https://app.example.com" }));
afterAll(() => GlobalRegistrator.unregister());

let assigned: string[];
let navigated: unknown[];
let realAssign: typeof window.location.assign;
const realNavigate = renewalDeps.navigate;
const navigate = ((options: unknown) => {
  navigated.push(options);
  return Promise.resolve();
}) as never;

beforeEach(() => {
  assigned = [];
  navigated = [];
  realAssign = window.location.assign;
  window.location.assign = ((address: string) => {
    assigned.push(address);
  }) as typeof window.location.assign;
  renewalDeps.navigate = (address) => assigned.push(address);
  window.sessionStorage.clear();
  resetEmbedForTests();
});
afterEach(() => {
  window.location.assign = realAssign;
  renewalDeps.navigate = realNavigate;
  resetEmbedForTests();
});

function embed() {
  configureEmbed({
    apiBaseUrl: "https://openbot.example.com",
    getAssertion: async () => "assertion",
  });
}

describe("signing in again after deleting an account", () => {
  test("embedded, it lands on the signed-out page and never moves the host page", async () => {
    embed();
    accountDeletionDeps.openSignIn(navigate);
    // The signed-out page is loaded on asking (a dynamic import), so wait for the navigation itself
    // rather than a fixed time: a file evaluates its imports afresh, and a busy runner took longer
    // than 20 ms, which sent this attempt's navigation into the retry's.
    await waitUntil(
      () => navigated.length > 0,
      "the app to navigate to the signed-out page",
      { every: 5 },
    );
    expect(assigned).toEqual([]);
    expect(navigated).toEqual([
      { to: "/embed-refused", search: { code: EMBED_SIGNED_OUT } },
    ]);
  });

  test("not embedded, the page loads the sign-in screen as before", async () => {
    accountDeletionDeps.openSignIn(navigate);
    await Bun.sleep(20);
    expect(assigned).toEqual(["/sign"]);
    expect(navigated).toEqual([]);
  });
});

describe("renewing a hosted sign-in", () => {
  test("embedded, the host page is not sent through the hosted sign-in", () => {
    embed();
    expect(renewHostedSignIn("/api/auth/hosted/start")).toBe("skipped");
    expect(assigned).toEqual([]);
  });

  test("not embedded, the sign-in is offered in place, and the page is sent nowhere by itself", () => {
    expect(renewHostedSignIn("/api/auth/hosted/start")).toBe("offered");
    expect(assigned).toEqual([]);
    settleRenewal(false);
  });
});
