import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, within } from "@testing-library/react";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { deploymentKeys } from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
import { ORGANIZATION_PATH, problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * WHERE THE DOCK IS NARROW, A CONTROL THAT LOSES ITS WORDS KEEPS AN ICON AND ITS NAME.
 *
 * Found on staging at a phone's width: the dock's narrow rules hid Write a reply's words, and Write
 * a reply had nothing else to show, so it was a blank gap; Stop kept its words beside Take over's icon
 * and pushed the row to the column's edge. So this reads every rule in the dock's stylesheet that
 * hides a control's words, draws the dock with what shows each of those controls (a question with
 * quick replies, one that takes words only, three requests of work that can be stopped and taken
 * over), and holds every one of them to an icon that stays and a name that is its words. A new narrow
 * rule for a control with no icon, or a control whose words go with no name, fails here.
 */
const NativeResponse = globalThis.Response;
const BOT = "general-assistant";
const HERE = "main-chat";
const REQUESTS = `${ORGANIZATION_PATH}/people/me/requests`;

const STYLES = readFileSync(
  join(
    import.meta.dir,
    "..",
    "src",
    "components",
    "channels",
    "requests",
    "request-dock.css",
  ),
  "utf8",
);

/**
 * The classes of the controls whose words a rule of the dock's stylesheet hides: each rule whose
 * selector ends in `<control> span` and says `display: none`.
 */
function controlsThatLoseTheirWords(css: string): string[] {
  const found = new Set<string>();
  const rule = /([^{}]+)\{([^{}]*)\}/g;
  for (const [, selector = "", body = ""] of css.matchAll(rule)) {
    if (!/display:\s*none/.test(body)) continue;
    for (const one of selector.split(/,(?![^(]*\))/)) {
      const words = one.trim().replace(/\s+/g, " ");
      const control = /(\.[\w-]+|:is\([^)]*\))\s+span$/.exec(words)?.[1];
      if (!control) continue;
      for (const name of control.match(/\.[\w-]+/g) ?? []) found.add(name);
    }
  }
  return [...found].sort();
}

let raised = 0;
function question(id: string, subject: string, options: string[]) {
  raised += 1;
  const at = new Date(Date.UTC(2026, 11, 31, 10, raised)).toISOString();
  return {
    id,
    version: 1,
    kind: "question",
    state: "open",
    botId: BOT,
    askingBotId: BOT,
    conversationId: HERE,
    askedFor: "sam",
    canAnswer: true,
    answeredIn: "here",
    subject,
    message: null,
    options,
    raisedAt: at,
    updatedAt: at,
    expiresAt: null,
    interruptId: null,
    toolCallId: null,
    responseSchema: null,
    source: { kind: "question", id },
    job: {
      taskId: `task-${id}`,
      runId: null,
      title: "Check tonight's doors time",
      state: "waiting",
      canStop: true,
    },
    later: null,
    receipt: null,
  };
}

let served: ReturnType<typeof question>[] = [];
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      if (url.pathname === REQUESTS)
        return NativeResponse.json({
          requests: served,
          counts: { open: served.length, later: 0 },
          nextCursor: null,
        });
      return problem(404, "Not here.");
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  await GlobalRegistrator.unregister();
});

/** A main chat's dock, as a Bot's main chat gives it Stop and Take over for its work. */
function Conversation() {
  const dock = useRequestDock({
    conversationId: HERE,
    botId: BOT,
    botName: "General Assistant",
    savedFinishOf: () => null,
    active: true,
    allWork: true,
    onReplyMessage: async () => undefined,
    onStop: () => undefined,
    onTakeOver: () => undefined,
    canTakeOver: () => true,
  });
  return <div>{dock.dock}</div>;
}

async function drawn(requests: ReturnType<typeof question>[]) {
  served = requests;
  const organization = currentOrganizationId();
  queryClient.setQueryData(deploymentKeys.redesign(organization), true);
  queryClient.setQueryData(requestKeys.served(organization), true);
  const root = createRootRoute({ component: Outlet });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/channel/$channelId",
        component: Conversation,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [`/channel/${HERE}`] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const dock = await view.findByRole("region", { name: "Pending requests" });
  await within(dock).findByRole("heading", { name: requests.at(-1)?.subject });
  return dock;
}

const DOCKS = {
  // Raised in this order; the newest, in front, takes words only.
  "three requests, the one in front taking words only": [
    question("q-tickets", "Should I look at ticket prices too?", ["Yes", "No"]),
    question("q-venue", "Which venue?", ["Fillmore", "Warfield"]),
    question("q-day", "Which day should I check the doors time for?", []),
  ],
  "a question with quick replies": [
    question("q-venue", "Which venue?", ["Fillmore", "Warfield"]),
  ],
};

test("the dock's stylesheet names the controls whose words step aside where it is narrow", () => {
  // Write a reply beside quick replies, and Take over and Stop beside the pager.
  expect(controlsThatLoseTheirWords(STYLES)).toEqual([
    ".rd-ask-other",
    ".rd-stop",
    ".rd-take-over",
  ]);
});

test("every control whose words step aside keeps an icon and is named by its words", async () => {
  const classes = controlsThatLoseTheirWords(STYLES);
  const seen = new Set<string>();
  for (const [what, requests] of Object.entries(DOCKS)) {
    const dock = await drawn(requests);
    for (const name of classes)
      for (const control of dock.querySelectorAll<HTMLElement>(name)) {
        seen.add(name);
        const words = control.querySelector("span")?.textContent?.trim();
        expect({
          what,
          control: name,
          icon: control.querySelector("svg") !== null,
          name: control.getAttribute("aria-label"),
        }).toEqual({ what, control: name, icon: true, name: words ?? null });
      }
    // The names a person's screen reader and a test find them by.
    within(dock).getByRole("button", { name: "Write a reply" });
    within(dock).getByRole("button", { name: "Take over" });
    within(dock).getByRole("button", { name: "Stop" });
    cleanup();
    queryClient.clear();
  }
  // None of them passes by not being drawn.
  expect([...seen].sort()).toEqual(classes);
});
