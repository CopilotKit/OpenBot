import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  CommentsPanel,
  type CommentsPanelProps,
} from "@/components/artifacts/comments/comments-panel";
import { PresenceAvatars } from "@/components/artifacts/presence/presence-avatars";
import type { ArtifactCommentThread } from "@/lib/api/generated/model";
import { deliverArtifactActivity } from "@/lib/artifacts/activity";
import { forgetCommentDraftsInMemory } from "@/lib/artifacts/comments/draft";
import { authKeys } from "@/lib/auth/queries";
import { queryClient } from "@/query-client";
import { fakeArtifactServer } from "./artifact-pages-api";
import { answerBotsList } from "./bots-api";
import { settleReactWork } from "./settle-react-work";

/*
 * The comments panel and the presence avatars as a viewer draws them, against the API's own shapes.
 * The server is faked at the fetch boundary: threads it keeps, and every write it was sent.
 */

beforeAll(() =>
  GlobalRegistrator.register({ url: "http://openbot.test/" } as never),
);
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const realFetch = global.fetch;
afterEach(() => {
  global.fetch = realFetch;
});

const ANA = {
  kind: "person",
  personId: "user_ana",
  name: "Ana Ruiz",
  image: null,
  botId: null,
  botName: null,
};

function thread(
  over: Partial<ArtifactCommentThread> = {},
): ArtifactCommentThread {
  return {
    id: "thread_1",
    artifactId: "art_1",
    version: 3,
    anchor: {
      kind: "text",
      exact: "Revenue grew in every region except the north",
    },
    status: "open",
    createdBy: ANA,
    createdAt: new Date(Date.now() - 120_000).toISOString(),
    updatedAt: new Date().toISOString(),
    resolvedAt: null,
    resolvedBy: null,
    botRequest: null,
    comments: [
      {
        id: "c1",
        threadId: "thread_1",
        body: "Can we say this in one sentence?",
        author: ANA,
        createdAt: new Date(Date.now() - 120_000).toISOString(),
        canDelete: true,
      },
    ],
    canResolve: true,
    ...over,
  };
}

let threads: ArtifactCommentThread[];
let writes: { method: string; path: string; body: unknown }[];

type Listed = {
  id: string;
  name: string;
  avatarSeed: string;
  pinned?: boolean;
};
const FEW: Listed[] = [
  { id: "atlas", name: "Atlas", avatarSeed: "atlas" },
  { id: "scout", name: "Scout", avatarSeed: "scout" },
];
/**
 * Hundreds of Bots, as the server pages them (50 at most to a page): Atlas made the artifact, Nova
 * is pinned, and Zephyr is the last made and the last by name, so on no first page.
 */
const MANY: Listed[] = [
  { id: "atlas", name: "Atlas", avatarSeed: "atlas" },
  ...Array.from({ length: 240 }, (_, index) => {
    const n = String(index + 1).padStart(3, "0");
    return { id: `bot-${n}`, name: `Helper ${n}`, avatarSeed: n };
  }),
  { id: "nova", name: "Nova", avatarSeed: "nova", pinned: true },
  { id: "zephyr", name: "Zephyr", avatarSeed: "zephyr" },
];
/** The Bots this person can use. */
let botsServed: Listed[] = FEW;
/** Every read of the Bots list, by address and query. */
let botReads: string[] = [];

function serving() {
  const fake = fakeArtifactServer();
  writes = [];
  botReads = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), "http://openbot.test");
    const path = url.pathname;
    const method = (init?.method ?? "GET").toUpperCase();
    const bots = answerBotsList(input, init, {
      visible: botsServed,
      pageSize: 50,
    });
    if (bots) {
      botReads.push(`${path}${url.search}`);
      return bots;
    }
    const base =
      "/api/v2/organizations/default/artifacts/art_1/comment-threads";
    if (path.startsWith(base) && method !== "GET") {
      const body = init?.body ? JSON.parse(String(init.body)) : null;
      writes.push({ method, path: path.slice(base.length), body });
      const id = path.slice(base.length).split("/")[1];
      const found = threads.find((one) => one.id === id) ?? threads[0];
      if (path.endsWith("/resolve") && found) found.status = "resolved";
      if (path.endsWith("/reopen") && found) found.status = "open";
      if (path.endsWith("/send-to-bot") && found)
        found.botRequest = {
          botId: body?.botId ?? "atlas",
          botName: body?.botId === "scout" ? "Scout" : "Atlas",
          sentBy: "user_ana",
          sentByName: "Ana Ruiz",
          sentAt: new Date().toISOString(),
          state: "waiting",
          conversationId: "conv_1",
        };
      return Response.json(found ?? thread(), { status: 201 });
    }
    fake.threads = threads;
    return fake.fetch(input, init);
  }) as typeof fetch;
}

beforeEach(() => {
  queryClient.clear();
  // Signed in, as the app always is when it draws an artifact's comments: a draft is this person's.
  queryClient.setQueryData(authKeys.currentUser(), { id: "user_ana" });
  window.localStorage.clear();
  forgetCommentDraftsInMemory();
  threads = [];
  botsServed = FEW;
  serving();
});

async function draw(props: Partial<CommentsPanelProps> = {}) {
  const root = createRootRoute();
  const panel = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => (
      <CommentsPanel
        artifactBotId="atlas"
        artifactId="art_1"
        currentVersion={4}
        {...props}
      />
    ),
  });
  const channel = createRoute({
    getParentRoute: () => root,
    path: "/channel/$channelId",
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([panel, channel]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, person: userEvent.setup({ document }) };
}

test("with no threads it says how the first one arrives, and a comment is left on the version on screen", async () => {
  const { view, person } = await draw();
  expect(
    await view.findByText(
      "No comments yet. Select something in the artifact to comment on it.",
    ),
  ).toBeTruthy();
  await person.type(view.getByLabelText("New comment"), "Looks good");
  await person.click(view.getByRole("button", { name: "Comment" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({
    method: "POST",
    path: "",
    body: { version: 4, body: "Looks good" },
  });
});

/*
 * REGRESSION (Alex Clarke, #openbot-dogfooding, 2026-12-08). He typed a review note in an
 * artifact's Comments tab, looked at Preview, and came back to an empty box with Comment greyed
 * out. The viewer's tabs draw only the open one, so the panel is drawn again each time, and the
 * box held its words itself. They are kept per artifact now, for a reload too.
 */
test("an unsent comment is still there when the panel is drawn again, and after a reload; sending forgets it", async () => {
  const note = "Can we confirm the baseline before we use this figure?";
  const first = await draw();
  await first.person.type(first.view.getByLabelText("New comment"), note);
  cleanup();

  // Drawn again, as coming back to the Comments tab draws it.
  const again = await draw();
  const box = again.view.getByLabelText("New comment") as HTMLTextAreaElement;
  expect(box.value).toBe(note);
  expect(
    (again.view.getByRole("button", { name: "Comment" }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
  // Another artifact's box is its own.
  cleanup();
  const other = await draw({ artifactId: "art_2" });
  expect(
    (other.view.getByLabelText("New comment") as HTMLTextAreaElement).value,
  ).toBe("");
  cleanup();

  // A reload: nothing in memory, the words read back from this browser.
  forgetCommentDraftsInMemory();
  const reloaded = await draw();
  expect(
    (reloaded.view.getByLabelText("New comment") as HTMLTextAreaElement).value,
  ).toBe(note);
  await reloaded.person.click(
    reloaded.view.getByRole("button", { name: "Comment" }),
  );
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]?.body).toEqual({ version: 4, body: note });
  await waitFor(() =>
    expect(
      (reloaded.view.getByLabelText("New comment") as HTMLTextAreaElement)
        .value,
    ).toBe(""),
  );
  cleanup();

  // Sent, it is gone for good: drawn again after a reload, the box is empty.
  forgetCommentDraftsInMemory();
  const after = await draw();
  expect(
    (after.view.getByLabelText("New comment") as HTMLTextAreaElement).value,
  ).toBe("");
});

test("an unsent reply stays open with its thread when the panel is drawn again; Cancel forgets it", async () => {
  threads = [thread()];
  const first = await draw();
  const card = await first.view.findByRole("article");
  await first.person.click(within(card).getByRole("button", { name: "Reply" }));
  await first.person.type(within(card).getByLabelText("Reply"), "On it");
  cleanup();

  const again = await draw();
  const back = await again.view.findByRole("article");
  const reply = (await within(back).findByLabelText(
    "Reply",
  )) as HTMLTextAreaElement;
  expect(reply.value).toBe("On it");
  await again.person.click(
    within(back).getByRole("button", { name: "Cancel" }),
  );
  cleanup();

  const closed = await draw();
  const card3 = await closed.view.findByRole("article");
  expect(within(card3).queryByLabelText("Reply")).toBeNull();
  await closed.person.click(
    within(card3).getByRole("button", { name: "Reply" }),
  );
  expect(
    (within(card3).getByLabelText("Reply") as HTMLTextAreaElement).value,
  ).toBe("");
});

test("a selection from the viewer anchors the new thread, and can be dropped", async () => {
  let cleared = false;
  const { view, person } = await draw({
    selection: {
      kind: "text",
      exact: "the north",
      prefix: "except ",
      suffix: ", where",
    },
    onClearSelection: () => {
      cleared = true;
    },
  });
  expect(await view.findByText("the north")).toBeTruthy();
  await person.type(view.getByLabelText("New comment"), "Which north?");
  await person.click(view.getByRole("button", { name: "Comment" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]?.body).toEqual({
    version: 4,
    body: "Which north?",
    anchor: {
      kind: "text",
      exact: "the north",
      prefix: "except ",
      suffix: ", where",
    },
  });
  expect(cleared).toBe(true);
});

test("a thread shows its quote, the version it was left on, and a Bot's reply as the Bot for the person", async () => {
  threads = [
    thread({
      comments: [
        ...thread().comments,
        {
          id: "c2",
          threadId: "thread_1",
          body: "Done. It now reads one sentence.",
          author: { ...ANA, kind: "bot", botId: "atlas", botName: "Atlas" },
          createdAt: new Date().toISOString(),
          canDelete: false,
        },
      ],
      botRequest: {
        botId: "atlas",
        botName: "Atlas",
        sentBy: "user_ana",
        sentByName: "Ana Ruiz",
        sentAt: new Date().toISOString(),
        state: "answered",
        conversationId: "conv_1",
      },
    }),
  ];
  const { view } = await draw();
  const card = await view.findByRole("article");
  expect(
    within(card).getByText("Revenue grew in every region except the north"),
  ).toBeTruthy();
  expect(within(card).getByText("v3")).toBeTruthy();
  expect(within(card).getByText("Atlas for Ana Ruiz")).toBeTruthy();
  expect(within(card).getByText(/Sent to Atlas/)).toBeTruthy();
  expect(
    within(card)
      .getByRole("link", { name: "Open the conversation" })
      .getAttribute("href"),
  ).toBe("/channel/conv_1");
  // Delete only on the comment the server says the person may delete.
  expect(
    within(card).getAllByRole("button", { name: "More for this comment" }),
  ).toHaveLength(1);
});

test("Resolve and Reopen only where the server says the person may", async () => {
  threads = [thread({ canResolve: false })];
  const first = await draw();
  await first.view.findByRole("article");
  expect(first.view.queryByRole("button", { name: "Resolve" })).toBeNull();
  cleanup();

  threads = [thread()];
  queryClient.clear();
  const { view, person } = await draw();
  await person.click(await view.findByRole("button", { name: "Resolve" }));
  await waitFor(() => expect(writes.at(-1)?.path).toBe("/thread_1/resolve"));
  // Resolved: it leaves the open list.
  await waitFor(() => expect(view.queryByRole("article")).toBeNull());
  await person.click(view.getByRole("tab", { name: "Resolved" }));
  await person.click(await view.findByRole("button", { name: "Reopen" }));
  await waitFor(() => expect(writes.at(-1)?.path).toBe("/thread_1/reopen"));
});

test("Send to Bot sends to the artifact's Bot by default or to one picked, and says it is working on it", async () => {
  threads = [thread()];
  const { view, person } = await draw();
  const card = await view.findByRole("article");
  await person.click(
    await within(card).findByRole("button", { name: /Send to Atlas/ }),
  );
  await waitFor(() =>
    expect(writes.at(-1)).toEqual({
      method: "POST",
      path: "/thread_1/send-to-bot",
      body: { botId: "atlas" },
    }),
  );
  expect(await view.findByText(/Atlas is working on it/)).toBeTruthy();
  // While it works, it isn't sent again.
  await waitFor(() =>
    expect(
      (
        within(view.getByRole("article")).getByRole("button", {
          name: /Send to Atlas/,
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true),
  );

  // Another Bot, picked from the menu beside it.
  threads[0] = thread();
  await queryClient.invalidateQueries();
  const again = await view.findByRole("article");
  await waitFor(() =>
    expect(
      (
        within(again).getByRole("button", {
          name: "Send to another Bot",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false),
  );
  await person.click(
    within(again).getByRole("button", { name: "Send to another Bot" }),
  );
  await person.click(await view.findByRole("option", { name: /Scout/ }));
  await waitFor(() => expect(writes.at(-1)?.body).toEqual({ botId: "scout" }));
});

test("with hundreds of Bots, Send to another Bot never reads the whole list, and typing finds one past the first page", async () => {
  botsServed = MANY;
  threads = [thread()];
  const { view, person } = await draw();
  const card = await view.findByRole("article");
  await within(card).findByRole("button", { name: /Send to Atlas/ });
  const more = within(card).getByRole("button", {
    name: "Send to another Bot",
  });
  await waitFor(() => expect((more as HTMLButtonElement).disabled).toBe(false));
  await person.click(more);

  // Nothing typed: the Bot it goes to by default first, then the pinned ones.
  const listbox = await view.findByRole("listbox", {
    name: "Bots to send it to",
  });
  await waitFor(() =>
    expect(
      within(listbox)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Atlas", "Nova"]),
  );

  const box = view.getByRole("combobox", { name: "Search your Bots" });
  await person.type(box, "qqq");
  expect(
    await view.findByText("No Bots match “qqq”. Try other words.", undefined, {
      timeout: 2000,
    }),
  ).toBeTruthy();

  await person.clear(box);
  await person.type(box, "zeph");
  await person.click(
    await view.findByRole("option", { name: "Zephyr" }, { timeout: 2000 }),
  );
  await waitFor(() =>
    expect(writes.at(-1)).toEqual({
      method: "POST",
      path: "/thread_1/send-to-bot",
      body: { botId: "zephyr" },
    }),
  );
  // Only the default Bot by id, the pinned page and the searches: no page past the first.
  const pastFirst = botReads.filter((read) => {
    const query = new URL(read, "http://openbot.test").searchParams;
    return query.has("cursor") && !query.has("search") && !query.has("ids");
  });
  expect(pastFirst).toEqual([]);
  expect(botReads.some((read) => read.includes("search=zeph"))).toBe(true);
});

test("a thread that failed says so, and the panel reads again when the socket says comments changed", async () => {
  threads = [];
  const { view } = await draw();
  await view.findByText(/^No comments yet\./);
  threads = [
    thread({
      botRequest: {
        botId: "atlas",
        botName: "Atlas",
        sentBy: "user_ana",
        sentByName: "Ana Ruiz",
        sentAt: new Date().toISOString(),
        state: "failed",
        conversationId: null,
      },
    }),
  ];
  deliverArtifactActivity({
    artifactId: "art_1",
    organizationId: "default",
    artifactChanged: ["comments"],
    threadId: "thread_1",
  });
  expect(
    await view.findByText("Atlas couldn't answer. Send it again."),
  ).toBeTruthy();
});

test("presence draws nobody while the person is alone, and the others first, then them, with a count past four", async () => {
  const me = {
    personId: "user_ana",
    name: "Ana Ruiz",
    image: null,
    since: "",
    isMe: true,
  };
  const alone = render(<PresenceAvatars viewers={[me]} />);
  expect(alone.container.innerHTML).toBe("");
  cleanup();

  const others = ["Ben Okafor", "Cy Li", "Dee Park", "Eve Sun", "Fay Wu"].map(
    (name, index) => ({
      personId: `u${index}`,
      name,
      image: null,
      since: "",
      isMe: false,
    }),
  );
  const view = render(<PresenceAvatars viewers={[me, ...others]} />);
  const list = view.getByRole("list", { name: "5 others have this open" });
  const faces = within(list).getAllByRole("img");
  expect(faces.map((face) => face.getAttribute("aria-label"))).toEqual([
    "Ben Okafor",
    "Cy Li",
    "Dee Park",
    "Eve Sun",
    "2 more: Fay Wu, Ana Ruiz (you)",
  ]);
});
