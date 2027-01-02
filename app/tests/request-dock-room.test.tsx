import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { act, cleanup, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { deploymentKeys } from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
import { ORGANIZATION_PATH, problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A DOCK CARD FITS ITS ROOM WITHOUT CLIPPING A CONTROL.
 *
 * The dock gives a card a bounded room, and what the card says scrolls there with its cut edge faded.
 * A question asked in parts kept its options and its own-words field inside such a scrolling box, so on
 * a short phone the field sat half under the fade and read as broken. The rule, for every kind of card:
 * only what a card says scrolls (its words, a tool's body, Keep going?'s summary and findings); every
 * control (an answer, a choice, Other, a field, Back, Next, Send) sits outside any box that scrolls,
 * and where the controls need more than the dock's room, the room grows to hold them (`cardRoom`,
 * dock-room-rule.test.ts, the phone's rule too). The geometry in a real browser, at 390x667 and
 * 1440x900, is the end-to-end check.
 *
 * Everything below `fetch` is real: the dock, its cards, the hooks, the generated client, the cache.
 */
const NativeResponse = globalThis.Response;
const BOT = "ledger";
const HERE = "conv-here";
const REQUESTS = `${ORGANIZATION_PATH}/people/me/requests`;

type Served = Record<string, unknown> & { id: string };
let served: Served[] = [];
let originalFetch: typeof fetch;

const WHY =
  "The launch review covers the signup flow, the billing emails and the pricing pages.";

function request(over: Partial<Served> & { id: string }): Served {
  const at = "2026-12-31T10:00:00.000Z";
  return {
    version: 1,
    kind: "question",
    state: "open",
    botId: BOT,
    askingBotId: BOT,
    conversationId: HERE,
    askedFor: "sam",
    canAnswer: true,
    answeredIn: "here",
    subject: "Include drafts?",
    message: WHY,
    raisedAt: at,
    updatedAt: at,
    expiresAt: null,
    interruptId: null,
    toolCallId: null,
    responseSchema: null,
    source: { kind: "question", id: over.id },
    job: null,
    later: null,
    receipt: null,
    ...over,
  };
}

/** Every kind of card the dock draws. */
const KINDS: Record<string, () => Served> = {
  "a question in parts": () =>
    request({
      id: "parts",
      subject: "Two things before I start",
      question: {
        question: "Two things before I start",
        parts: [
          {
            header: "Renewals",
            question: "Should I include renewals in the pipeline comparison?",
            options: ["Yes", "No"],
          },
          {
            header: "Regions",
            question: "Which regions should the comparison cover?",
            options: ["All regions", "EMEA only"],
          },
        ],
      },
    }),
  "a question with choices": () =>
    request({ id: "q", options: ["Include drafts", "Leave drafts out"] }),
  "a question that wants a file": () =>
    request({
      id: "file",
      subject: "Add the Q4 pricing sheet",
      question: { question: "Add the Q4 pricing sheet", wants: "file" },
    }),
  "an approval": () =>
    request({
      id: "a",
      kind: "approval",
      subject: "Send the launch notes to the whole company",
      allowedDecisions: ["allow_once", "allow_always", "deny"],
      source: { kind: "approval", id: "a" },
    }),
  "a run at its limit": () =>
    request({
      id: "r",
      kind: "run_limit",
      subject: "Keep going?",
      message: null,
      allowedChoices: ["keep_going", "stop"],
      source: { kind: "paused_run", id: "interrupt-r" },
      pausedRun: {
        id: "0123456789abcdef0123456789abcdef",
        reason: "step_limit",
        verdict: "progressing",
        steps: 50,
        host: { kind: "task", title: "Month-end close" },
        summary: WHY,
      },
    }),
  // A Bot connected over plain AG-UI asks through an interrupt: the same card, the same room.
  "a connected Bot's question": () =>
    request({
      id: "i",
      interruptId: "interrupt-1",
      responseSchema: { type: "string" },
      source: { kind: "interrupt", id: "interrupt-1" },
    }),
};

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
      const one = /\/requests\/([^/]+)/.exec(url.pathname);
      const found = served.find((each) => each.id === one?.[1]);
      return found ? NativeResponse.json(found) : problem(404, "Not here.");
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

function Conversation() {
  const { channelId } = useParams({ strict: false }) as { channelId: string };
  const dock = useRequestDock({
    conversationId: channelId,
    botId: BOT,
    botName: "Ledger",
    savedFinishOf: () => null,
    active: true,
    onReplyMessage: async () => undefined,
  });
  return <div>{dock.dock}</div>;
}

async function drawn(kind: string) {
  const made = KINDS[kind];
  if (!made) throw new Error(`no ${kind}`);
  served = [made()];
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
  const card = await within(dock).findByRole("article");
  await within(card).findAllByRole("button");
  return card;
}

/** A box that scrolls, and so may fade its cut edge: what a card says, or anything set to scroll. */
const SCROLLS =
  ".rd-said, .run-limit-said, .run-limit-found, [class*='overflow-y-auto'], [class*='overflow-auto'], [class*='overflow-y-scroll']";

/** Each control of a card, named, and the box that scrolls around it inside the card, if one does. */
function controls(card: HTMLElement) {
  return [
    ...card.querySelectorAll<HTMLElement>(
      'button, input:not([type="hidden"]), textarea, select, [contenteditable="true"]',
    ),
  ]
    .filter((control) => !control.closest("[hidden], [inert]"))
    .map((control) => {
      const scroller = control.parentElement?.closest(SCROLLS);
      return {
        control: `${control.tagName.toLowerCase()} ${
          control.getAttribute("aria-label") ??
          control.getAttribute("placeholder") ??
          control.closest("label")?.textContent ??
          control.textContent ??
          ""
        }`.trim(),
        scrolls: Boolean(scroller && card.contains(scroller)),
      };
    });
}

for (const kind of Object.keys(KINDS))
  test(`no control of ${kind} scrolls under the card's fade`, async () => {
    const card = await drawn(kind);
    const found = controls(card);
    expect(found.length).toBeGreaterThan(0);
    for (const one of found)
      expect({ kind, ...one }).toEqual({
        kind,
        control: one.control,
        scrolls: false,
      });
  });

test("a question in parts takes words through Other, and its field is drawn outside the fade too", async () => {
  const card = await drawn("a question in parts");
  expect(
    within(card).queryByRole("textbox", { name: /in your own words/ }),
  ).toBeNull();
  await userEvent
    .setup({ document })
    .click(within(card).getByRole("button", { name: "Other" }));
  await act(() => settleReactWork());
  const field = within(card).getByRole("textbox", {
    name: "Renewals, in your own words",
  });
  expect(document.activeElement).toBe(field);
  for (const one of controls(card))
    expect({ ...one }).toEqual({ control: one.control, scrolls: false });
});
