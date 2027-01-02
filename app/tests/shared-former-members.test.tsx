import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { BotLookProvider } from "@/components/agents/bot-look";
import { GroupChat } from "@/components/channels/group-chat";
import { leadBotOf } from "@/components/redesign-shell/shell-state";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * WHO LEFT IS STILL NAMED, AND A COLLEAGUE'S BOT IS DRAWN IN ITS OWN COLOURS, as Morgan read them on
 * staging (31 Dec). Ines had left and Tom had been taken out: Morgan read "Someone started this
 * conversation", Ines's message under "Someone who left", "asked by someone who left", and her own
 * line as the server's sentence, "Morgan Test removed Tom Test.", not "You removed Tom Test". And
 * Courier, the Bot Ines brought in, was a blank grey orb: Morgan has no record of it. Through the real
 * GroupChat, against a server that answers as the API now does: each page names who its lines name
 * and who is no longer in it (`formerMembers`), and the members list says what every Bot's orb is
 * drawn from (`avatarSeed`, `finish`).
 */

const CHANNEL = "shared-former";
const MORGAN = {
  userId: "morgan",
  email: "morgan@example.test",
  name: "Morgan Test",
  creator: true,
};
const PAT = {
  userId: "pat",
  email: "pat@example.test",
  name: "Pat Test",
  creator: false,
};
const INES = { id: "ines", name: "Ines Test", email: "ines@example.test" };
const TOM = { id: "tom", name: "Tom Test", email: "tom@example.test" };
const ATLAS = { id: "atlas", name: "Atlas" };
// Ines's Bot: Morgan can't use it elsewhere, so only the conversation says how it looks.
const COURIER = {
  id: "courier",
  name: "Courier",
  avatarSeed: "courier-seed",
  finish: "ruby",
};

type Line = GroupFixture["messages"][number];
const at = (minute: number) =>
  `2026-12-31T09:${String(minute).padStart(2, "0")}:00Z`;
const line = (
  id: string,
  who: string,
  text: string,
  minute: number,
  over: Partial<Line> = {},
): Line => ({
  id,
  ownerUserId: who,
  agentId: null,
  text,
  status: "completed",
  createdAt: at(minute),
  ...over,
});
const membership = (
  id: string,
  minute: number,
  event: NonNullable<Line["event"]> & Record<string, unknown>,
  text: string,
): Line => line(id, String(event.actorId ?? ""), text, minute, { event });

const transcript: Line[] = [
  membership(
    "s1",
    0,
    { action: "started_from", actorId: INES.id, startedFrom: "elsewhere" },
    "Ines Test started this conversation from another one.",
  ),
  line("i1", INES.id, "Here is the venue shortlist.", 1),
  line("b1", INES.id, "Kept for the team.", 2, {
    agentId: COURIER.id,
    askedBy: INES.id,
  }),
  membership(
    "r1",
    3,
    { action: "removed", actorId: MORGAN.userId, personId: TOM.id },
    "Morgan Test removed Tom Test.",
  ),
  membership("l1", 4, { action: "left", actorId: INES.id }, "Ines Test left."),
];

let group: GroupFixture;
let originalFetch: typeof fetch;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setCurrentOrganization("default");
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(String(input), "http://localhost");
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: MORGAN.userId, role: "user", email: MORGAN.email },
      });
    if (url.pathname === conversationPath(CHANNEL))
      return Response.json({
        conversation: {
          id: CHANNEL,
          name: "Offsite planning",
          botIds: [ATLAS.id, COURIER.id],
          threadId: "t",
          active: true,
          lastMessageAt: null,
          shared: true,
          run: 1,
        },
      });
    if (url.pathname.endsWith("/typing") || url.pathname.endsWith("/presence"))
      return new Response(null, { status: 204 });
    // Morgan's own Bots: Atlas only.
    const bots = answerBotsList(url, init, {
      visible: [{ id: ATLAS.id, name: ATLAS.name, avatarSeed: "atlas-seed" }],
    });
    if (bots) return bots;
    const read = answerGroupRead(url, init, CHANNEL, group);
    if (read) return read;
    const approvals = approvalInboxResponse(url.pathname, {
      enabled: true,
      requests: [],
      rules: [],
      teamRules: [],
      questions: [],
    });
    if (approvals) return approvals;
    return Response.json({ detail: "Not served." }, { status: 404 });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

async function open(fixture: GroupFixture) {
  group = fixture;
  queryClient.setQueryData(deploymentKeys.redesign("default"), true);
  queryClient.setQueryData(
    deploymentKeys.sharedConversationAttachments(),
    false,
  );
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => (
        <BotLookProvider value="orb">
          <GroupChat channelId={CHANNEL} shared />
        </BotLookProvider>
      ),
    }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await view.findByText("Here is the venue shortlist.");
  return view;
}

const theServerNow: GroupFixture = {
  bots: [{ ...ATLAS, avatarSeed: "atlas-seed" }, COURIER],
  people: [MORGAN, PAT],
  formerMembers: [
    { kind: "person", ...INES },
    { kind: "person", ...TOM },
  ],
  messages: transcript,
};

/** Whose each person's message is, as its article is named. */
const personMessages = (view: ReturnType<typeof render>) =>
  [...view.container.querySelectorAll("article[data-slot=person-message]")].map(
    (one) => one.getAttribute("aria-label"),
  );

const membershipLines = (view: ReturnType<typeof render>) =>
  [...view.container.querySelectorAll("[data-slot=membership-line]")].map(
    (one) => one.textContent,
  );

test("somebody who left keeps their name on what they said and asked, and my own lines are mine", async () => {
  const view = await open(theServerNow);
  // Her message under her name, her Bot's reply asked by her.
  expect(personMessages(view)).toEqual([INES.name]);
  await waitFor(() =>
    expect(view.container.textContent).toContain(
      "Courier · asked by Ines Test",
    ),
  );
  expect(view.container.textContent).not.toMatch(/who left/i);

  expect(membershipLines(view)).toEqual([
    "Ines Test started this conversation from another one. Nothing said there is copied here.",
    "You removed Tom Test",
    "Ines Test left",
  ]);
});

test("a Bot somebody else brought in is drawn in its own colours for someone who can't use it elsewhere", async () => {
  const view = await open(theServerNow);
  const speaker = view.container.querySelector('[data-speaker="courier"]');
  const orb = await waitFor(() => {
    const found = speaker?.querySelector("[data-palette]");
    if (!found) throw new Error("no orb yet");
    return found;
  });
  expect(orb.getAttribute("data-palette")).not.toBe("none");
});

test("a server from before names nobody who left, and the lines say so as they did", async () => {
  const view = await open({
    ...theServerNow,
    bots: [ATLAS, { id: COURIER.id, name: COURIER.name }],
    formerMembers: undefined,
  });
  expect(personMessages(view)).toEqual(["Someone who left"]);
  // The line about somebody it can't name is the server's own sentence.
  expect(membershipLines(view)).toContain("Morgan Test removed Tom Test.");
});

test("a conversation opens in the list of the first of its Bots that is the person's own", () => {
  // Courier leads, but isn't Morgan's: Atlas, which is, leads her list.
  expect(leadBotOf([COURIER.id, ATLAS.id], [ATLAS.id])).toBe(ATLAS.id);
  // None of its Bots is hers: no Bot's list, so the one she was in stays.
  expect(leadBotOf([COURIER.id], [ATLAS.id])).toBeUndefined();
  // Her Bots not read yet: its first, as before.
  expect(leadBotOf([COURIER.id, ATLAS.id], undefined)).toBe(COURIER.id);
});
