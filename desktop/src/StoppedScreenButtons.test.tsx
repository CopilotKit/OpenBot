/**
 * Every button and link on the setup window's stopped screens acts, or says why it couldn't. None
 * leaves the screen exactly as it was.
 *
 * A Mac on 1.2.24: "OpenBot is stopped. Your OpenBot license has ended." with Sign in to the
 * licence's organization, pressed four times. Each press signed in (the CLI kept the sign-in it
 * already had, in the other organization), renewing was refused again, and the same card came back.
 * To the person, the button did nothing. The window's own fake had signed in to the licence's
 * organization on every press, so no test saw it.
 *
 * So this walks every control on each stopped screen, and every control a press brings up, from a
 * fresh window each time. The desktop answers as the real one does: the CLI keeps a sign-in that
 * still works (`already_authenticated`) unless it is signed out first, and its approval page signs in
 * to the organization the browser has open, which nothing here changes. A press acts when the screen
 * after it differs from the screen before, or it opened the browser or copied or saved the logs. Then
 * again with the browser and the logs refused: every press says so.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { useEffect } from "react";
import type { LocalReport } from "./localEvalCli";
import { mockModuleForThisFile } from "./moduleMock";

type Answer = (command: string, args?: Record<string, unknown>) => unknown;

let calls: Array<{ command: string; args?: Record<string, unknown> }> = [];
let answer: Answer = () => {
  throw new Error("no stop is set up");
};

await mockModuleForThisFile("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args?: Record<string, unknown>) => {
    calls.push({ command, args });
    return answer(command, args);
  },
}));

const { LocalIntelligence, LocalStatus, useLocalSequence } = await import(
  "./LocalIntelligence"
);

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  calls = [];
});
afterAll(() => GlobalRegistrator.unregister());

function report(overrides: Partial<LocalReport> = {}): LocalReport {
  return {
    outcome: "completed",
    stack: {
      id: "local-abc123",
      installedRelease: "0.13.14",
      step: "ready",
      urls: {
        api: "http://localhost:64770",
        dashboard: "http://cpk.localhost:64771",
        gateway: "ws://localhost:64772",
      },
      hasFailedStep: false,
      updateInProgress: false,
      unfinishedUpdate: null,
      observed: null,
    },
    reason: null,
    readiness: "unknown",
    licence: "unknown",
    licenceExpiresAt: null,
    checksPassed: false,
    ...overrides,
  };
}

const ended = report({ readiness: "stopped", licence: "expired" });
const terms = {
  status: "required",
  accepted: false,
  version: "developer-edition-2026-10-01-web",
  url: "https://copilotkit.example.com/legal/developer-edition",
  organizationName: "Acme",
};

/**
 * Each stop, by what renewing the ended licence answers, every time. Nothing the person can press
 * here changes the answer, so each press must say that it didn't.
 */
const stops: Record<string, () => unknown> = {
  "the licence belongs to another organization": () =>
    report({
      outcome: "blocked",
      stack: null,
      reason: "other-organization",
      licenceOrganization: "Globex",
      signedInOrganization: "Acme",
    }),
  "the licence service refused it in the licence's own organization": () =>
    report({
      outcome: "failed",
      stack: null,
      reason: "licence-unverified",
      licenceOrganization: "Acme",
      signedInOrganization: "Acme",
    }),
  "the renewal timed out": () => {
    throw new Error("timeout");
  },
  "the sign-in has ended": () =>
    report({
      outcome: "blocked",
      stack: null,
      reason: "authentication-required",
    }),
  "the agreement is asked again": () =>
    report({
      outcome: "blocked",
      stack: null,
      reason: "eula-acceptance-required",
    }),
};

/** The desktop, stopped at `renewal`, answering as the real one does. */
function desktop(renewal: () => unknown, refuse: boolean): Answer {
  return (command, args) => {
    switch (command) {
      case "run_local_eval":
        return ended;
      case "renew_local_eval":
        return renewal();
      case "local_eval_terms":
        return terms;
      // The CLI keeps a sign-in that still works, unless OpenBot signs it out first. Either way it
      // lands in the organization the browser has open, which is the one it was in.
      case "sign_in_to_copilotkit":
        return {
          signedIn: true,
          alreadySignedIn: args?.switchAccount !== true,
        };
      case "plugin:opener|open_url":
      case "troubleshooting_logs":
      case "save_troubleshooting_logs":
        if (refuse) throw new Error("refused");
        return command === "troubleshooting_logs" ? "the logs" : null;
      case "wake_engine":
      case "local_eval_steps":
      case "local_eval_answer_landed":
      case "local_eval_update_step":
      case "local_eval_download":
      case "back_end_wait_ended":
      case "cancel_local_eval":
      case "copilotkit_sign_in_page":
        return null;
      default:
        throw new Error(`unexpected ${command}`);
    }
  };
}

/** The setup window: the status card and the screen under it, holding one sequence. */
function Window() {
  const sequence = useLocalSequence({
    root: "/tmp/openbot",
    stack: "local-abc123",
    connected: true,
    onStart: async () => "started",
    pollDelays: [0, 0, 0],
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, on arrival.
  useEffect(() => sequence.start(), []);
  return (
    <>
      <LocalStatus sequence={sequence} />
      <LocalIntelligence sequence={sequence} offerStart />
    </>
  );
}

/** Waits until the window stops changing: everything a press started has answered. */
async function settle(container: HTMLElement) {
  let last = container.innerHTML;
  let still = 0;
  for (let tries = 0; tries < 160 && still < 4; tries++) {
    await act(() => new Promise((done) => setTimeout(done, 25)));
    const now = container.innerHTML;
    still = now === last ? still + 1 : 0;
    last = now;
  }
}

/** A control by its role and name, as a person finds it. */
function controls(container: HTMLElement): Map<string, HTMLElement> {
  const found = new Map<string, HTMLElement>();
  for (const element of container.querySelectorAll<HTMLElement>(
    "button, a[href]",
  )) {
    if (element instanceof HTMLButtonElement && element.disabled) continue;
    const name = (
      element.getAttribute("aria-label") ??
      element.textContent ??
      ""
    ).trim();
    found.set(
      `${element.tagName === "A" ? "link" : "button"} "${name}"`,
      element,
    );
  }
  return found;
}

/** A fresh window, stopped, with `path` pressed in order. */
async function reach(path: string[]) {
  const view = render(<Window />);
  await settle(view.container);
  for (const step of path) {
    const control = controls(view.container).get(step);
    if (!control) throw new Error(`${step} is gone`);
    fireEvent.click(control);
    await settle(view.container);
  }
  return view;
}

/** What a press does outside the window: refused, with `refuse`, so the window must say so. */
const OUTSIDE = [
  "plugin:opener|open_url",
  "troubleshooting_logs",
  "save_troubleshooting_logs",
];

/** Every press on this stop, and on what each press brings up, that left the screen as it was. */
async function deadPresses(stop: string, refuse: boolean): Promise<string[]> {
  answer = desktop(stops[stop], refuse);
  const dead: string[] = [];
  const paths: string[][] = [[]];
  while (paths.length > 0) {
    const path = paths.shift() ?? [];
    const first = await reach(path);
    const here = [...controls(first.container).keys()];
    expect(here.length).toBeGreaterThan(0);
    cleanup();
    for (const name of here) {
      const view = await reach(path);
      const control = controls(view.container).get(name);
      if (!control) throw new Error(`${name} is gone`);
      const before = view.container.innerHTML;
      const asked = calls.length;
      fireEvent.click(control);
      await settle(view.container);
      // Opened the browser, or copied or saved the logs: an act the window needn't redraw for.
      const actedOutside = calls
        .slice(asked)
        .some((call) => OUTSIDE.includes(call.command));
      const changed = view.container.innerHTML !== before;
      if (!changed && !(actedOutside && !refuse))
        dead.push([...path, name].join(" > "));
      else if (path.length < 2) {
        const brought = [...controls(view.container).keys()].filter(
          (key) => !here.includes(key),
        );
        if (brought.length > 0) paths.push([...path, name]);
      }
      cleanup();
    }
  }
  return dead;
}

for (const stop of Object.keys(stops)) {
  test(`${stop}: every button and link acts, or says it couldn't`, async () => {
    expect(await deadPresses(stop, false)).toEqual([]);
    expect(await deadPresses(stop, true)).toEqual([]);
  }, 120_000);
}
