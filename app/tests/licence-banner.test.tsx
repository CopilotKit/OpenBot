/**
 * The license banner in OpenBot's own page. OpenBot Desktop reads the free license of the backend
 * it runs on this computer, and renews it through CopilotKit's CLI; the page asks it through the IPC
 * Tauri injects into the Desktop window (`window.__TAURI_INTERNALS__`, read by `desktopShell`).
 * These tests stand in for exactly that object, answering the way the shell's `openbot-desktop`
 * plugin answers (`licence`, `renew_licence`, `licence_terms` and `licence_sign_in` in
 * desktop/src-tauri/src/desktop_page.rs, with `local_eval::Report`, `local_eval::Terms` and
 * `local_eval::AccountSignIn` as they serialize, a renewal's `licenceOrganization` and
 * `signedInOrganization` included), and nothing else: the component, its query and
 * its mutation are the real ones.
 *
 * The license ran out on a dogfooding Mac with nobody told: the only warning was in the setup
 * window, which isn't on screen while OpenBot runs. The clock is fixed (`setSystemTime`), and the
 * page counts the days itself.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { LicenceBanner } from "@/components/layout/licence-banner";
import type { DesktopLicence } from "@/lib/desktop/queries";
import { queryClient } from "@/query-client";

type Call = { command: string; args: unknown };

const NOW = Date.parse("2026-12-09T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const AGREEMENT = "https://copilotkit.example.com/legal/developer-edition";
const VERSION = "developer-edition-2026-10-01-web";

let calls: Call[];
let licence: DesktopLicence | null;
/** A Desktop from before the license banner: Tauri refuses its commands. */
let olderDesktop: boolean;
/** Connected to an OpenBot that runs elsewhere. */
let connected: boolean;
/** What `local renew` answers: with no acceptance, and with one. */
let renewWithout: Record<string, unknown>;
let renewAccepted: Record<string, unknown>;
/** The CopilotKit sign-in has ended, as it does 30 days after setup, until `licence_sign_in`. */
let signedOut: boolean;

/** A `local_eval::Report`, as it serializes. */
function report(
  outcome: "completed" | "blocked" | "failed",
  reason: string | null,
) {
  return {
    outcome,
    stack:
      outcome === "completed"
        ? {
            id: "local-abc123",
            installedRelease: "0.9.0",
            step: "ready",
            urls: {
              api: "http://127.0.0.1:4201",
              dashboard: "http://127.0.0.1:4202",
              gateway: "http://127.0.0.1:4203",
            },
            hasFailedStep: false,
            updateInProgress: false,
            unfinishedUpdate: null,
            observed: null,
          }
        : null,
    reason,
    readiness: "unknown",
    licence: "unknown",
    licenceExpiresAt: null,
    updateTo: null,
    checksPassed: false,
  };
}

/** The shell's plugin commands, as desktop_page.rs answers them. */
async function shellInvoke(command: string, args?: Record<string, unknown>) {
  calls.push({ command, args });
  const name = command.replace("plugin:openbot-desktop|", "");
  if (olderDesktop)
    throw `openbot-desktop.${name} not allowed. Command not found`;
  // `local_eval::Failure::Unavailable`, as every license command refuses while connected.
  if (connected) throw "unavailable";
  if (name === "licence") return licence;
  if (name === "renew_licence") {
    // The CLI asks for the sign-in before it reads an acceptance (local_eval_ipc_tests.rs).
    if (signedOut) return report("blocked", "authentication-required");
    const answer = args?.acceptedEulaVersion ? renewAccepted : renewWithout;
    // Renewed: the shell forgets the license it read until its next status.
    if (answer.outcome === "completed") licence = null;
    return answer;
  }
  if (name === "licence_terms")
    return {
      status: "required",
      accepted: false,
      version: VERSION,
      url: AGREEMENT,
      organizationName: "Acme",
    };
  if (name === "licence_sign_in") {
    signedOut = false;
    return { signedIn: true };
  }
  throw `command ${command} not found`;
}

/** What the window's IPC answers with: the shell, or a test's wrapper around it. */
let shellAnswer: typeof shellInvoke = shellInvoke;

function inDesktop() {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: (command: string, args?: Record<string, unknown>) =>
      shellAnswer(command, args),
    transformCallback: () => 0,
  };
}

function endsIn(days: number): DesktopLicence {
  return {
    licence: "valid",
    expiresAt: new Date(NOW + days * DAY).toISOString(),
  };
}

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:3010/" }));
beforeEach(() => {
  setSystemTime(new Date(NOW));
  calls = [];
  olderDesktop = false;
  connected = false;
  licence = endsIn(14);
  renewWithout = report("completed", null);
  renewAccepted = report("completed", null);
  signedOut = false;
  shellAnswer = shellInvoke;
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  setSystemTime();
});
afterAll(async () => {
  await new Promise((resolve) => setTimeout(resolve, 50));
  await GlobalRegistrator.unregister();
});

const banner = { name: "OpenBot license" } as const;
const commands = () => calls.map((call) => call.command);

function show() {
  return render(
    <QueryClientProvider client={queryClient}>
      <LicenceBanner />
    </QueryClientProvider>,
  );
}

/** The banner is never drawn: the shell was asked, and answered, and nothing shows. */
async function expectNoBanner(view: ReturnType<typeof show>) {
  await waitFor(() =>
    expect(commands()).toContain("plugin:openbot-desktop|licence"),
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(view.queryByRole("complementary", banner)).toBeNull();
}

test("more than two weeks before the license ends, nothing is shown", async () => {
  inDesktop();
  licence = endsIn(15);
  await expectNoBanner(show());
});

test("two weeks before it ends, the banner says so with Renew, and can be closed for this launch", async () => {
  inDesktop();
  const view = show();
  await view.findByRole("complementary", banner);
  expect(view.getByRole("button", { name: "Renew" })).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Dismiss" }));
  await waitFor(() =>
    expect(view.queryByRole("complementary", banner)).toBeNull(),
  );
  // Drawn again in the same launch, it stays closed.
  cleanup();
  queryClient.clear();
  await expectNoBanner(show());
});

test("Renew renews in one click where nothing is asked of the person, and the banner goes", async () => {
  inDesktop();
  const view = show();
  fireEvent.click(await view.findByRole("button", { name: "Renew" }));
  await waitFor(() =>
    expect(view.queryByRole("complementary", banner)).toBeNull(),
  );
  // Asked with no agreement accepted: OpenBot never accepts one by itself.
  expect(calls).toContainEqual({
    command: "plugin:openbot-desktop|renew_licence",
    args: {},
  });
  expect(commands()).not.toContain("plugin:openbot-desktop|licence_terms");
});

test("when CopilotKit asks for its agreement again, the banner links it and Accept and renew renews with its version", async () => {
  inDesktop();
  renewWithout = report("blocked", "eula-acceptance-required");
  const view = show();
  fireEvent.click(await view.findByRole("button", { name: "Renew" }));
  const agreement = await view.findByRole("link", {
    name: "Read the license agreement",
  });
  expect(agreement.getAttribute("href")).toBe(AGREEMENT);
  expect(agreement.getAttribute("target")).toBe("_blank");
  // Nothing accepted until the person presses it.
  expect(
    calls.filter(
      (call) =>
        call.command === "plugin:openbot-desktop|renew_licence" &&
        (call.args as Record<string, unknown>)?.acceptedEulaVersion,
    ),
  ).toEqual([]);

  fireEvent.click(view.getByRole("button", { name: "Accept and renew" }));
  await waitFor(() =>
    expect(view.queryByRole("complementary", banner)).toBeNull(),
  );
  expect(calls).toContainEqual({
    command: "plugin:openbot-desktop|renew_licence",
    args: { acceptedEulaVersion: VERSION },
  });
});

/**
 * One press, the way a signed-in app re-authenticates and carries on: the CopilotKit sign-in made at
 * setup lasts 30 days, as the licence does, so Renew usually finds it ended. Renew signs in through
 * the desktop app at once and renews, with no Sign in to press.
 */
test("signed out of CopilotKit, Renew signs in by itself, then renews: one press", async () => {
  inDesktop();
  signedOut = true;
  const view = show();
  fireEvent.click(await view.findByRole("button", { name: "Renew" }));
  await waitFor(() =>
    expect(view.queryByRole("complementary", banner)).toBeNull(),
  );
  expect(view.queryByRole("button", { name: "Sign in to renew" })).toBeNull();
  const asked = commands();
  expect(asked.indexOf("plugin:openbot-desktop|licence_sign_in")).toBeLessThan(
    asked.lastIndexOf("plugin:openbot-desktop|renew_licence"),
  );
});

test("Accept and renew with the sign-in ended signs in, then renews with that acceptance: one press", async () => {
  inDesktop();
  renewWithout = report("blocked", "eula-acceptance-required");
  const view = show();
  fireEvent.click(await view.findByRole("button", { name: "Renew" }));
  const accept = await view.findByRole("button", { name: "Accept and renew" });
  signedOut = true;
  fireEvent.click(accept);
  await waitFor(() =>
    expect(view.queryByRole("complementary", banner)).toBeNull(),
  );
  const renewals = calls.filter(
    (call) => call.command === "plugin:openbot-desktop|renew_licence",
  );
  expect(renewals.at(-1)?.args).toEqual({ acceptedEulaVersion: VERSION });
  expect(commands()).toContain("plugin:openbot-desktop|licence_sign_in");
});

test("a renewal that fails says so and offers Renew again", async () => {
  inDesktop();
  renewWithout = report("failed", "local-command-failed");
  const view = show();
  fireEvent.click(await view.findByRole("button", { name: "Renew" }));
  expect(await view.findByRole("alert")).toBeTruthy();
  expect(view.getByRole("button", { name: "Renew" })).toBeTruthy();
  expect(view.getByRole("complementary", banner)).toBeTruthy();
});

/**
 * A Mac on 1.2.23: the CopilotKit sign-in was moved to another organization in a terminal, and the
 * license service refused every renewal. Renew said "Couldn't renew your license. Try again." for
 * days. The desktop app now names both organizations (`local_eval::renew_checked`), and the banner
 * offers the sign-in to the license's own, which renews.
 *
 * Then a Mac on 1.2.24: Sign in to the license's organization pressed four times, and the banner
 * stayed as it was. The CLI keeps a sign-in that still works (`login --json` answers
 * `already_authenticated`, with no browser), and its approval page signs in to the organization the
 * browser has open. This shell answers the same way: `licence_sign_in` keeps the sign-in it has unless
 * `switchAccount` signs it out first, and then signs in to the browser's organization.
 */
test("a license for another organization than the sign-in: Switch organization, then a sign-in that asks before signing out, then renews", async () => {
  inDesktop();
  licence = {
    licence: "expired",
    expiresAt: new Date(NOW - DAY).toISOString(),
  };
  let signedInTo = "Acme";
  /** The organization the browser has open, which the approval page signs in to. */
  let browserOn = "Acme";
  const blocked = () => ({
    ...report("blocked", "other-organization"),
    licenceOrganization: "Globex",
    signedInOrganization: signedInTo,
  });
  renewWithout = blocked();
  const answer = shellAnswer;
  shellAnswer = async (command, args) => {
    if (command.endsWith("|licence_sign_in")) {
      calls.push({ command, args });
      if (args?.switchAccount !== true)
        return { signedIn: true, alreadySignedIn: true };
      signedInTo = browserOn;
      renewWithout =
        signedInTo === "Globex" ? report("completed", null) : blocked();
      return { signedIn: true, alreadySignedIn: false };
    }
    return answer(command, args);
  };
  const view = show();
  fireEvent.click(await view.findByRole("button", { name: "Renew" }));
  const signIn = await view.findByRole("button", { name: "Sign in to Globex" });
  expect(view.queryByRole("button", { name: "Renew" })).toBeNull();
  expect(view.queryByRole("alert")).toBeNull();
  expect(
    view
      .getByRole("link", { name: "Switch organization" })
      .getAttribute("href"),
  ).toBe("https://dashboard.operations.copilotkit.ai/org");

  // Signing in signs this computer out first, so it asks, and Cancel leaves everything as it was.
  fireEvent.click(signIn);
  fireEvent.click(await view.findByRole("button", { name: "Cancel" }));
  expect(commands()).not.toContain("plugin:openbot-desktop|licence_sign_in");

  // Signed in again with the browser still on Acme: the banner says so, never the same banner.
  fireEvent.click(
    await view.findByRole("button", { name: "Sign in to Globex" }),
  );
  fireEvent.click(
    await view.findByRole("button", { name: "Sign out and continue" }),
  );
  await waitFor(() =>
    expect(
      calls.find((call) => call.command.endsWith("|licence_sign_in"))?.args,
    ).toEqual({ switchAccount: true }),
  );
  await view.findByRole("button", { name: "Sign in to Globex" });
  expect(view.getByRole("status")).toBeTruthy();

  // Switched to Globex at the dashboard: the sign-in lands there, and the license renews.
  browserOn = "Globex";
  fireEvent.click(view.getByRole("button", { name: "Sign in to Globex" }));
  fireEvent.click(
    await view.findByRole("button", { name: "Sign out and continue" }),
  );
  await waitFor(() =>
    expect(view.queryByRole("complementary", banner)).toBeNull(),
  );
  const asked = commands();
  expect(
    asked.lastIndexOf("plugin:openbot-desktop|licence_sign_in"),
  ).toBeLessThan(asked.lastIndexOf("plugin:openbot-desktop|renew_licence"));
});

test("a sign-in that couldn't sign out of the other organization says so, and offers Renew again", async () => {
  inDesktop();
  licence = {
    licence: "expired",
    expiresAt: new Date(NOW - DAY).toISOString(),
  };
  renewWithout = {
    ...report("blocked", "other-organization"),
    licenceOrganization: "Globex",
    signedInOrganization: "Acme",
  };
  const answer = shellAnswer;
  shellAnswer = async (command, args) => {
    if (command.endsWith("|licence_sign_in")) {
      calls.push({ command, args });
      return { signedIn: true, alreadySignedIn: true };
    }
    return answer(command, args);
  };
  const view = show();
  fireEvent.click(await view.findByRole("button", { name: "Renew" }));
  fireEvent.click(
    await view.findByRole("button", { name: "Sign in to Globex" }),
  );
  fireEvent.click(
    await view.findByRole("button", { name: "Sign out and continue" }),
  );
  expect(await view.findByRole("alert")).toBeTruthy();
  expect(view.getByRole("button", { name: "Renew" })).toBeTruthy();
});

test("a renewal the license service refused in the license's own organization says to get help, with no Renew", async () => {
  inDesktop();
  licence = {
    licence: "expired",
    expiresAt: new Date(NOW - DAY).toISOString(),
  };
  renewWithout = {
    ...report("failed", "licence-unverified"),
    licenceOrganization: "Acme",
    signedInOrganization: "Acme",
  };
  const view = show();
  fireEvent.click(await view.findByRole("button", { name: "Renew" }));
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Renew" })).toBeNull(),
  );
  expect(view.queryByRole("button", { name: /^Sign in/ })).toBeNull();
  expect(view.queryByRole("alert")).toBeNull();
  expect(view.getByRole("complementary", banner)).toBeTruthy();
});

test("in the last three days, and once it has ended, it can't be closed", async () => {
  inDesktop();
  licence = endsIn(2);
  const view = show();
  await view.findByRole("complementary", banner);
  expect(view.getByRole("button", { name: "Renew" })).toBeTruthy();
  expect(view.queryByRole("button", { name: "Dismiss" })).toBeNull();
  cleanup();
  queryClient.clear();

  licence = {
    licence: "expired",
    expiresAt: new Date(NOW - DAY).toISOString(),
  };
  const ended = show();
  await ended.findByRole("complementary", banner);
  expect(ended.getByRole("button", { name: "Renew" })).toBeTruthy();
  expect(ended.queryByRole("button", { name: "Dismiss" })).toBeNull();
});

test("a license the shell last read as valid has ended by the page's own clock", async () => {
  inDesktop();
  licence = endsIn(-1 / 24);
  const view = show();
  await view.findByRole("complementary", banner);
  expect(view.queryByRole("button", { name: "Dismiss" })).toBeNull();
});

test("an older Desktop app without the commands draws nothing and throws nothing", async () => {
  inDesktop();
  olderDesktop = true;
  const view = show();
  await expectNoBanner(view);
  expect(commands()).toEqual(["plugin:openbot-desktop|licence"]);
});

test("connected to an OpenBot elsewhere, the shell refuses the question and nothing is drawn", async () => {
  inDesktop();
  connected = true;
  await expectNoBanner(show());
});

test("before the shell has read the license, nothing is drawn", async () => {
  inDesktop();
  licence = null;
  await expectNoBanner(show());
});

test("a self-hosted OpenBot, in a browser with no Desktop around it, draws nothing and asks nothing", async () => {
  const view = show();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(view.queryByRole("complementary", banner)).toBeNull();
  expect(calls).toEqual([]);
});
