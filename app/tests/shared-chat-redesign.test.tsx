import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { GroupChat, SHARED_NO_FILES } from "@/components/channels/group-chat";
import {
  FollowRunContext,
  RejoinWaitsContext,
} from "@/components/channels/use-shared-turn-streams";
import { deploymentKeys } from "@/lib/deployment/queries";
import type { followRun, RunEnd } from "@/lib/live/run-stream";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
  problem,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * A shared conversation in the new design, through the real GroupChat, against a server that answers
 * as the API does: the people's messages under their faces and names, the empty start, the message
 * box (Message the group, Mention someone, files only where the server takes them), which Bot is
 * answering whom, and the page saying the person no longer has access when the server cuts their
 * live reply off.
 */

const CHANNEL = "shared-redesign";
const MORGAN = {
  userId: "morgan",
  email: "morgan@example.test",
  name: "Morgan Reyes",
  creator: true,
};
const INES = {
  userId: "ines",
  email: "ines@example.test",
  name: "Ines Duarte",
  creator: false,
};
const COURIER = { id: "courier", name: "Courier" };
const ATLAS = { id: "atlas", name: "Atlas" };

type Line = GroupFixture["messages"][number];
const at = (minute: number) =>
  `2026-12-30T09:${String(minute).padStart(2, "0")}:00Z`;
const said = (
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

let group: GroupFixture;
let redesign = true;
let takesFiles = false;
let takenOut = false;
/** Every message sent, as its body reached the server. */
let sends: Record<string, unknown>[] = [];
/** Every file uploaded, by name. */
let uploads: string[] = [];
let joins = 0;
/** Who drives the conversation, as the server holds it; absent from a server that predates it. */
let driver: { personId?: string; run: number; refuse?: boolean } = {
  personId: MORGAN.userId,
  run: 3,
};
/** The run each Take over named. */
let takeOvers: number[] = [];

/** The fake gateway: each run followed, with how to end it as the server would. */
type Followed = Parameters<typeof followRun>[0] & {
  left: boolean;
  end: (why: RunEnd) => void;
};
let followed: Followed[] = [];
const fakeFollow: typeof followRun = (input) => {
  const entry: Followed = {
    ...input,
    left: false,
    end: (why) => act(() => input.onEnd(why)),
  };
  followed.push(entry);
  return () => {
    entry.left = true;
  };
};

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
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: MORGAN.userId, role: "user", email: MORGAN.email },
      });
    // Taken out, everything about the conversation is not found for her, as the server answers.
    if (takenOut && url.pathname.startsWith(conversationPath(CHANNEL)))
      return problem(
        404,
        "Couldn't find that conversation.",
        "CONVERSATION_NOT_FOUND",
      );
    // A file the box uploads to the conversation, stored under an id of the server's.
    if (init?.body instanceof FormData) {
      const file = init.body.get("file") as File;
      uploads.push(file.name);
      return Response.json(
        {
          id: `stored-${uploads.length}`,
          name: file.name,
          mimeType: file.type,
        },
        { status: 201 },
      );
    }
    if (
      url.pathname === conversationPath(CHANNEL, "/messages") &&
      method === "POST"
    ) {
      sends.push(JSON.parse(String(init?.body ?? "{}")));
      return Response.json({}, { status: 202 });
    }
    // The conversation, with who drives it as the server names them.
    if (url.pathname === conversationPath(CHANNEL) && method === "GET")
      return Response.json({
        conversation: {
          id: CHANNEL,
          name: "Launch plan",
          botIds: [COURIER.id, ATLAS.id],
          threadId: "t",
          active: true,
          lastMessageAt: null,
          shared: true,
          driver: "person",
          ...(driver.personId ? { driverPersonId: driver.personId } : {}),
          run: driver.run,
        },
      });
    // Take over, as the server answers it: the run named must be the one it holds.
    if (url.pathname === conversationPath(CHANNEL, "/take-over")) {
      const { expectedRun } = JSON.parse(String(init?.body ?? "{}"));
      takeOvers.push(expectedRun);
      if (driver.refuse || expectedRun !== driver.run)
        return problem(
          409,
          "Somebody else just took this conversation over.",
          "DRIVER_CHANGED",
        );
      driver = { personId: MORGAN.userId, run: driver.run + 1 };
      // The server writes the change into the transcript, for everyone in it.
      group = {
        ...group,
        messages: [
          ...group.messages,
          said(`took-${driver.run}`, "", "Morgan took over", 59, {
            role: "system",
            event: { action: "took_over", actorId: MORGAN.userId },
          }),
        ],
      };
      return Response.json({
        conversationId: CHANNEL,
        driver: "person",
        driverPersonId: MORGAN.userId,
        tookOver: false,
        run: driver.run,
      });
    }
    if (url.pathname === conversationPath(CHANNEL, "/join-tokens")) {
      joins += 1;
      return Response.json(
        {
          joinToken: `token-${joins}`,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          threadId: "t-courier",
          runId: null,
          realtime: {
            clientUrl: "/api/intelligence/client",
            topic: "thread:t-courier",
          },
        },
        { status: 201 },
      );
    }
    if (url.pathname.endsWith("/typing") || url.pathname.endsWith("/presence"))
      return new Response(null, { status: 204 });
    const bots = answerBotsList(url, init, {
      visible: [
        {
          id: COURIER.id,
          name: COURIER.name,
          avatarSeed: "courier-seed",
          finish: "cobalt",
        },
        { id: ATLAS.id, name: ATLAS.name, avatarSeed: "atlas-seed" },
      ],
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
  sends = [];
  uploads = [];
  followed = [];
  joins = 0;
  driver = { personId: MORGAN.userId, run: 3 };
  takeOvers = [];
  redesign = true;
  takesFiles = false;
  takenOut = false;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** Morgan opens the conversation, as the group route draws it. */
async function open(fixture: GroupFixture) {
  group = fixture;
  // What getDeployment says, as the app reads it.
  queryClient.setQueryData(deploymentKeys.redesign("default"), redesign);
  queryClient.setQueryData(
    deploymentKeys.sharedConversationAttachments(),
    takesFiles,
  );
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => (
        <FollowRunContext.Provider value={fakeFollow}>
          <RejoinWaitsContext.Provider value={[20, 20]}>
            <GroupChat channelId={CHANNEL} shared />
          </RejoinWaitsContext.Provider>
        </FollowRunContext.Provider>
      ),
    }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await view.findByRole("textbox", { hidden: true, name: "Message" });
  return view;
}

const twoPeople = (messages: Line[]): GroupFixture => ({
  bots: [COURIER, ATLAS],
  people: [MORGAN, INES],
  messages,
});

test("another person's messages are headed once per run with their face and name; mine are the sent bubble", async () => {
  const view = await open(
    twoPeople([
      said("i1", INES.userId, "Morning, both.", 0),
      said("i2", INES.userId, "Running ten minutes late.", 1),
      said("b1", MORGAN.userId, "Noted.", 2, {
        agentId: COURIER.id,
        askedBy: MORGAN.userId,
      }),
      said("i3", INES.userId, "Here's the plan.", 3, {
        files: [
          { id: "f1", name: "plan.csv", mimeType: "text/csv", sizeBytes: 2048 },
        ],
      }),
      said("m1", MORGAN.userId, "Welcome back.", 4),
    ]),
  );
  await view.findByText("Welcome back.");

  const hers = view.getAllByRole("article", { name: INES.name });
  expect(hers.map((one) => one.textContent)).toEqual([
    "IDInes DuarteMorning, both.",
    "Running ten minutes late.",
    "IDInes DuarteHere's the plan.plan.csv2 KB",
  ]);
  // Headed at the start of each run: a Bot's line between her messages starts a new one.
  expect(hers.map((one) => one.hasAttribute("data-labelled"))).toEqual([
    true,
    false,
    true,
  ]);
  // Her file is a row to open or download.
  view.getByRole("button", { name: "View plan.csv" });
  view.getByRole("link", { name: "Download plan.csv" });

  // Mine: the sent bubble, with no name over it.
  const mine = view.container.querySelector("[data-slot=sent-message]");
  expect(mine?.textContent).toBe("Welcome back.");
  expect(view.queryByRole("article", { name: "You" })).toBeNull();
});

test("my messages take the colour its first Bot saved, as a group takes its lead Bot's", async () => {
  const view = await open(
    twoPeople([said("m1", MORGAN.userId, "Welcome back.", 0)]),
  );
  await view.findByText("Welcome back.");
  const mine = view.container.querySelector("[data-slot=sent-message]");
  // Courier is the first Bot and saved Cobalt; the bubble's colour is read from the nearest finish.
  expect(mine?.closest("[data-finish]")?.getAttribute("data-finish")).toBe(
    "cobalt",
  );
});

test("with the switch off, a shared conversation keeps today's lines", async () => {
  redesign = false;
  const view = await open(
    twoPeople([said("i1", INES.userId, "Morning, both.", 0)]),
  );
  await view.findByText("Morning, both.");
  expect(view.container.querySelector("[data-slot=person-message]")).toBeNull();
  expect(view.queryByRole("button", { name: "Mention someone" })).toBeNull();
  expect(view.container.querySelector("[data-finish]")).toBeNull();
});

test("an empty shared conversation shows its Bots and says to use @", async () => {
  const view = await open(twoPeople([]));
  const start = await waitFor(() => {
    const found = view.container.querySelector("[data-slot=group-start]");
    if (!found) throw new Error("no start yet");
    return found;
  });
  expect(start.textContent).toBe("Use @ to ask a Bot in this group.");
  expect(
    start.querySelectorAll("[data-slot=group-start-orbs] > span"),
  ).toHaveLength(2);
});

test("the box is a message to the group, and Mention someone writes @ in it", async () => {
  const view = await open(
    twoPeople([said("i1", INES.userId, "Morning, both.", 0)]),
  );
  const form = view.container.querySelector('form[data-slot="composer"]');
  await waitFor(() => expect(form?.textContent).toContain("Message the group"));

  // Mention someone writes @ at the caret, as typing it does (a real browser's opening of the
  // menu from it is held by shared-chat-layout.test.tsx).
  const mention = view.getByRole("button", { name: "Mention someone" });
  expect(mention.getAttribute("title")).toBe("Mention someone");
  const user = userEvent.setup({ document });
  await user.click(mention);
  const box = view.getByRole("textbox", { name: "Message" });
  await waitFor(() => expect(box.textContent).toBe("@"));
});

test("where the server takes files, a person's message carries the ones they attached", async () => {
  takesFiles = true;
  const view = await open(
    twoPeople([said("i1", INES.userId, "Morning, both.", 0)]),
  );
  const form = view.container.querySelector(
    'form[data-slot="composer"]',
  ) as HTMLFormElement;
  fireEvent.drop(form.parentElement as HTMLElement, {
    dataTransfer: {
      files: [new File(["a,b\n1,2"], "plan.csv", { type: "text/csv" })],
      items: [],
      types: ["Files"],
    },
  });
  await view.findByLabelText("Remove plan.csv");
  expect(uploads).toEqual(["plan.csv"]);

  const user = userEvent.setup({ document });
  await user.click(view.getByRole("textbox", { name: "Message" }));
  await user.keyboard("Here's the plan");
  await waitFor(() =>
    expect(
      (view.getByLabelText("Send message") as HTMLButtonElement).disabled,
    ).toBe(false),
  );
  await user.click(view.getByLabelText("Send message"));

  await waitFor(() => expect(sends).toHaveLength(1));
  expect(sends[0]?.attachmentIds).toEqual(["stored-1"]);
  expect(sends[0]?.text).toBe("Here's the plan");
});

test("where the server takes no files, the box says why and sends none", async () => {
  const view = await open(
    twoPeople([said("i1", INES.userId, "Morning, both.", 0)]),
  );
  // No Attach a file: the + menu says why instead.
  await userEvent
    .setup({ document })
    .click(view.getByRole("button", { name: "Message options" }));
  const note = await view.findByRole("note", { hidden: true });
  expect(note.textContent).toBe(SHARED_NO_FILES);
  expect(view.queryByRole("menuitem", { name: "Attach a file" })).toBeNull();

  // A file dropped on the box is refused with the same reason, and nothing is uploaded.
  const form = view.container.querySelector(
    'form[data-slot="composer"]',
  ) as HTMLFormElement;
  fireEvent.drop(form.parentElement as HTMLElement, {
    dataTransfer: {
      files: [new File(["x"], "plan.csv", { type: "text/csv" })],
      items: [],
      types: ["Files"],
    },
  });
  const refusal = await view.findByRole("alert", { hidden: true });
  expect(refusal.textContent).toContain(`not attached. ${SHARED_NO_FILES}`);
  expect(uploads).toEqual([]);
});

test("while a Bot works for someone else, the box says who it is answering, with no Take over", async () => {
  const view = await open(
    twoPeople([
      said("i1", INES.userId, "@Courier what's on today?", 0),
      said("b1", INES.userId, "", 1, {
        agentId: COURIER.id,
        askedBy: INES.userId,
        status: "running",
        runId: "r1",
      }),
    ]),
  );
  const line = await waitFor(() => {
    const found = view.container.querySelector("[data-slot=answering-line]");
    if (!found) throw new Error("no line yet");
    return found;
  });
  expect(line.textContent).toBe("Courier is answering Ines Duarte");
  expect(line.getAttribute("data-driver-id")).toBe(INES.userId);
  expect(view.queryByRole("button", { name: "Take over" })).toBeNull();
});

const drivingLine = (view: ReturnType<typeof render>) =>
  view.container.querySelector<HTMLElement>("[data-slot=driving-line]");

test("when someone else drives, the box says who, and Take over names the run read and makes me the driver", async () => {
  driver = { personId: INES.userId, run: 3 };
  const view = await open(twoPeople([said("i1", INES.userId, "Morning.", 0)]));
  const line = await waitFor(() => {
    const found = drivingLine(view);
    if (!found) throw new Error("no driving line yet");
    return found;
  });
  expect(line.textContent).toBe("IDInes Duarte is drivingTake over");
  expect(line.getAttribute("data-driver-id")).toBe(INES.userId);
  // Taking over changes who drives and nothing else: the box is still there to write in.
  view.getByRole("textbox", { hidden: true, name: "Message" });

  fireEvent.click(view.getByRole("button", { name: "Take over" }));
  await waitFor(() => expect(drivingLine(view)).toBeNull());
  expect(takeOvers).toEqual([3]);
  // My own line in the transcript, from the server, with no live connection to bring it.
  expect(
    await view.findByText("You took over this conversation"),
  ).not.toBeNull();
});

test("a Take over somebody beat me to says so, and the line shows who drives now", async () => {
  driver = { personId: INES.userId, run: 3, refuse: true };
  const view = await open(twoPeople([said("i1", INES.userId, "Morning.", 0)]));
  fireEvent.click(await view.findByRole("button", { name: "Take over" }));
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toBe(
    "Somebody else just took this conversation over.",
  );
  expect(drivingLine(view)?.getAttribute("data-driver-id")).toBe(INES.userId);
});

test("while I drive, or on a server that doesn't say who drives, there is no driving line", async () => {
  const mine = await open(twoPeople([said("i1", INES.userId, "Morning.", 0)]));
  await mine.findByText("Morning.");
  await settleReactWork();
  expect(drivingLine(mine)).toBeNull();
  cleanup();
  queryClient.clear();

  driver = { run: 0 };
  const older = await open(twoPeople([said("i1", INES.userId, "Morning.", 0)]));
  await older.findByText("Morning.");
  await settleReactWork();
  expect(drivingLine(older)).toBeNull();
});

test("my own running turn has no answering line: my Stop is on its line", async () => {
  const view = await open(
    twoPeople([
      said("m1", MORGAN.userId, "@Courier what's on today?", 0),
      said("b1", MORGAN.userId, "", 1, {
        agentId: COURIER.id,
        askedBy: MORGAN.userId,
        status: "running",
        runId: "r1",
      }),
    ]),
  );
  await view.findByRole("button", { name: "Stop" });
  expect(view.container.querySelector("[data-slot=answering-line]")).toBeNull();
});

const twoRunning = () =>
  twoPeople([
    said("i1", INES.userId, "@Courier @Atlas go", 0),
    said("b1", INES.userId, "", 1, {
      agentId: COURIER.id,
      askedBy: INES.userId,
      status: "running",
      runId: "r1",
    }),
    said("b2", INES.userId, "", 2, {
      agentId: ATLAS.id,
      askedBy: INES.userId,
      status: "running",
      runId: "r2",
    }),
  ]);

test("taken out while a reply streams: the server's 4404 close leaves every stream and says so, with no rejoin", async () => {
  const view = await open(twoRunning());
  await waitFor(() => expect(followed).toHaveLength(2));
  const joinsBefore = joins;

  takenOut = true;
  (followed[0] as Followed).end("gone");

  const lost = await waitFor(() => {
    const found = view.container.querySelector("[data-slot=access-lost]");
    if (!found) throw new Error("not yet");
    return found;
  });
  expect(lost.getAttribute("role")).toBe("status");
  // The other reply's stream is left too, and nothing joins again.
  expect((followed[1] as Followed).left).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 80));
  expect(joins).toBe(joinsBefore);
  expect(followed).toHaveLength(2);
  expect(view.queryByText("@Courier @Atlas go")).toBeNull();
});

test("taken out while a reply streams: a new join refused as not found says so too", async () => {
  const view = await open(twoRunning());
  await waitFor(() => expect(followed).toHaveLength(2));

  // The socket drops; joining again, the server no longer has her in the conversation.
  takenOut = true;
  (followed[0] as Followed).end("closed");

  await waitFor(() =>
    expect(
      view.container.querySelector("[data-slot=access-lost]"),
    ).not.toBeNull(),
  );
  expect((followed[1] as Followed).left).toBe(true);
  expect(followed).toHaveLength(2);
});
