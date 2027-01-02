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
  within,
} from "@testing-library/react";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import { SidePanelProvider } from "@/components/redesign-shell/side-panel/side-panel";
import { SubthreadList } from "@/components/redesign-shell/subthread-list/subthread-list";
import { StartGroupDialog } from "@/components/shared-conversation/start-group-dialog";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { answerBotAttention, answerBotsList, attentionOf } from "./bots-api";
import {
  answerGroupRead,
  CONVERSATIONS_PATH,
  conversationPath,
  noContent,
  ORGANIZATION_PATH,
  problem,
} from "./conversations-api";
import {
  MEMBERS_PATH,
  membersResponse,
  organizationMember,
} from "./organizations-api";
import { settleReactWork } from "./settle-react-work";

/*
 * LEAVING AND DELETING FROM THE SUBTHREAD LIST, AND STARTING A GROUP, in the new design, through the
 * list's own components on a stand-in server that answers as the spec says: a conversation somebody
 * else owns says so (`owner` false), so its row offers Archive and Leave, never Rename or Delete;
 * leaving takes the person out with their own id (removeConversationMember), and the server stops
 * listing it. A shared conversation the person owns, started by them or handed to them, offers Leave
 * and the one Delete every conversation has, which takes only them out: the others keep it (David:
 * "shared is only for you"). Start a group starts a shared conversation with this Bot, the people
 * and the other Bots ticked, and opens it.
 *
 * The stand-in server keeps who is in each conversation and lists a conversation only to the people
 * in it, as the real one does. A delete takes only the caller out while anybody else is in it, and
 * deletes it once nobody else is; it reads nothing else from the request, as the real one reads
 * nothing that deletes a conversation for everyone.
 */
const HERE = ORGANIZATION_PATH.split("/").at(-1) as string;
const OPS = "bot_ops";
const SUCCESS = "bot_success";
const MINE = "mine_plain";
const OURS = "ours_shared";
const THEIRS = "theirs_shared";
const HANDED = "handed_shared";
const now = Date.parse("2026-12-30T12:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

type Wire = Record<string, unknown> & {
  id: string;
  botIds: string[];
  lastMessageAt: string;
  shared?: true;
};

function row(id: string, minutes: number, extra: Partial<Wire> = {}): Wire {
  return {
    id,
    name: "Operations",
    botIds: [OPS],
    threadId: `${id}_t`,
    active: true,
    lastMessageAt: ago(minutes),
    summary: id,
    opening: null,
    lastMessage: "Done.",
    lastMessageBotId: OPS,
    lastMessagePersonId: null,
    createdAt: ago(minutes),
    pinned: false,
    pinRank: null,
    archivedAt: null,
    driver: "person",
    lastReadAt: ago(minutes),
    canRename: true,
    task: false,
    work: [],
    ...extra,
  };
}

let conversations: Wire[] = [];
const writes: [string, string, unknown][] = [];
/** Each write's Idempotency-Key, in the order written. */
const keys: (string | null)[] = [];
/** Each delete's query string, as sent: empty when it asks for nothing beyond the delete. */
const deletesAsked: string[] = [];
const DANA = { userId: "dana", email: "dana@example.test", name: "Dana" };
const MAYA = { userId: "maya", email: "maya@example.test", name: "Maya" };
const THEO = { userId: "theo", email: "theo@example.test", name: "Theo" };
let started: Wire | undefined;
/** Who is signed in. The rows are written as Dana reads them; anybody else owns none of them. */
let me = DANA.userId;
/** Who is in each conversation; one not named here has only Dana in it. */
let members: Record<string, string[]> = {};
const peopleIn = (id: string) => members[id] ?? [DANA.userId];

const bots = [
  { id: OPS, name: "Operations", avatarSeed: "operations", mine: true },
  { id: SUCCESS, name: "Success", avatarSeed: "success", mine: true },
];
const attention = {
  bots: [attentionOf(OPS, "Operations"), attentionOf(SUCCESS, "Success")],
};

function listed(url: URL): Response {
  const query = url.searchParams;
  // Only the conversations the caller is in, as the caller reads them.
  let rows = conversations
    .filter((one) => peopleIn(one.id).includes(me))
    .map((one) => (me === DANA.userId ? one : { ...one, owner: false }));
  const botId = query.get("botId");
  if (botId) rows = rows.filter((one) => one.botIds.includes(botId));
  // The ranked subthread list leaves shared conversations out.
  if (query.has("archived") || query.has("driver"))
    rows = rows.filter((one) => one.shared !== true);
  rows = [...rows].sort((one, other) =>
    other.lastMessageAt.localeCompare(one.lastMessageAt),
  );
  return Response.json({ conversations: rows, nextCursor: null });
}

/** The caller out of a conversation: the others stay in it. */
function takeOut(id: string) {
  members = { ...members, [id]: peopleIn(id).filter((one) => one !== me) };
}

/** The server's side of the writes, as the spec answers them. */
function write(method: string, url: URL, body: unknown): Response {
  const path = url.pathname;
  writes.push([method, path, body]);
  const out = path.match(/\/conversations\/([^/]+)\/members\/([^/]+)$/);
  if (method === "DELETE" && out) {
    const [, id, member] = out.map(decodeURIComponent);
    if (member !== me) return problem(403, "Not yours.", "FORBIDDEN");
    takeOut(id as string);
    return noContent();
  }
  const gone = conversations.find((one) => path === conversationPath(one.id));
  if (method === "DELETE" && gone) {
    deletesAsked.push(url.search);
    // deleteConversation: only the caller out while anybody else is in it; deleted once nobody is.
    if (peopleIn(gone.id).some((one) => one !== me)) takeOut(gone.id);
    else conversations = conversations.filter((one) => one !== gone);
    return noContent();
  }
  if (method === "POST" && path === CONVERSATIONS_PATH) {
    const asked = body as { botIds: string[]; shared?: boolean };
    started = row("started_group", 0, {
      botIds: asked.botIds,
      ...(asked.shared ? { shared: true as const } : {}),
    });
    conversations = [...conversations, started];
    members = { ...members, [started.id]: [me] };
    return Response.json({ conversation: started }, { status: 201 });
  }
  return problem(404, "Not served here.", "NOT_FOUND");
}

/**
 * happy-dom lays nothing out, so the list's virtual rows draw none: its scroller gets the size a
 * desktop window gives it.
 */
function sizeTheList(): () => void {
  const proto = HTMLElement.prototype;
  const saved = {
    offsetHeight: Object.getOwnPropertyDescriptor(proto, "offsetHeight"),
    offsetWidth: Object.getOwnPropertyDescriptor(proto, "offsetWidth"),
  };
  const sized = (name: "offsetHeight" | "offsetWidth", size: number) => {
    const own = saved[name];
    Object.defineProperty(proto, name, {
      configurable: true,
      get(this: HTMLElement) {
        if (this.id === "topicList") return size;
        return own?.get?.call(this) ?? 0;
      },
    });
  };
  sized("offsetHeight", 900);
  sized("offsetWidth", 310);
  return () => {
    for (const [name, own] of Object.entries(saved))
      if (own) Object.defineProperty(proto, name, own);
      else Reflect.deleteProperty(proto, name);
  };
}

const originalFetch = globalThis.fetch;
let originalOrganization: string | undefined;
let unsize = () => {};

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://127.0.0.1:53114/",
    width: 1440,
    height: 900,
  });
  document.documentElement.dataset.redesign = "";
  unsize = sizeTheList();
  originalOrganization = currentOrganizationId();
  setCurrentOrganization(HERE);
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1:53114");
      const method = (init?.method ?? "GET").toUpperCase();
      const botList = answerBotsList(input, init, { visible: bots });
      if (botList) return botList;
      const counts = answerBotAttention(input, init, attention);
      if (counts) return counts;
      if (method !== "GET") {
        keys.push(new Headers(init?.headers).get("Idempotency-Key"));
        return write(
          method,
          url,
          init?.body ? JSON.parse(String(init.body)) : undefined,
        );
      }
      if (url.pathname.endsWith("/deployment"))
        return Response.json({
          edition: "team",
          generativeUi: true,
          selfHostBanner: false,
          localEvaluation: false,
          sharedConversations: true,
          redesign: true,
          personalOrder: true,
        });
      if (url.pathname === ME_PATH)
        return meResponse({
          user: {
            id: me,
            role: "user",
            email: me === MAYA.userId ? MAYA.email : DANA.email,
          },
        });
      if (url.pathname === MEMBERS_PATH)
        return membersResponse(String(input), [
          organizationMember("Dana", DANA.email, "member", { id: "dana" }),
          organizationMember("Maya", MAYA.email, "member", { id: "maya" }),
          organizationMember("Theo", THEO.email, "member", { id: "theo" }),
        ]);
      if (url.pathname === `${ORGANIZATION_PATH}/tasks`)
        return Response.json({ tasks: [], nextCursor: null });
      if (url.pathname === CONVERSATIONS_PATH) return listed(url);
      const ours = answerGroupRead(url, init, OURS, {
        bots: [{ id: OPS, name: "Operations" }],
        people: [
          { ...DANA, creator: true },
          { ...MAYA, creator: false },
          { ...THEO, creator: false },
        ],
        messages: [],
      });
      if (ours) return ours;
      // Maya started it; Dana is in it.
      const theirs = answerGroupRead(url, init, THEIRS, {
        bots: [{ id: OPS, name: "Operations" }],
        people: [
          { ...MAYA, creator: true },
          { ...DANA, creator: false },
        ],
        messages: [],
      });
      if (theirs) return theirs;
      // Theo started it and left; Dana was made the owner since.
      const handed = answerGroupRead(url, init, HANDED, {
        bots: [{ id: OPS, name: "Operations" }],
        people: [
          { ...DANA, creator: true },
          { ...MAYA, creator: false },
        ],
        messages: [],
      });
      if (handed) return handed;
      const one = conversations.find(
        (each) => url.pathname === conversationPath(each.id),
      );
      if (one && peopleIn(one.id).includes(me))
        return Response.json({ conversation: { ...one, members: [] } });
      return problem(404, "Not served here.", "NOT_FOUND");
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(async () => {
  cleanup();
  queryClient.clear();
  writes.length = 0;
  keys.length = 0;
  deletesAsked.length = 0;
  started = undefined;
  me = DANA.userId;
  await settleReactWork();
});

afterAll(async () => {
  globalThis.fetch = originalFetch;
  setCurrentOrganization(originalOrganization);
  unsize();
  await GlobalRegistrator.unregister();
});

function view(path: string, page = () => <SubthreadList />) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: createRootRoute({
      component: () => (
        <ShellProvider>
          <SidePanelProvider>{page()}</SidePanelProvider>
        </ShellProvider>
      ),
    }),
  });
  const { container } = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { container, router };
}

/** The whole page, dialogs included (they draw outside the list). */
const ui = () => within(document.body);

const rowButton = (root: HTMLElement, id: string) =>
  root.querySelector<HTMLButtonElement>(`button[data-topic][data-ref="${id}"]`);

/** Opens a row's menu as a right-click does, and answers the options it offers, by name. */
async function menuOf(root: HTMLElement, id: string): Promise<string[]> {
  const button = rowButton(root, id);
  if (!button) throw new Error(`no row ${id}`);
  act(() => {
    fireEvent.contextMenu(button);
  });
  await waitFor(() =>
    expect(document.querySelectorAll("[data-action]").length).toBeGreaterThan(
      0,
    ),
  );
  return Array.from(
    document.querySelectorAll<HTMLElement>("[data-action]"),
  ).map((item) => item.dataset.action ?? "");
}

function press(action: string) {
  const item = document.querySelector<HTMLElement>(`[data-action="${action}"]`);
  if (!item) throw new Error(`no ${action} in the menu`);
  act(() => item.click());
}

function setUp() {
  conversations = [
    row(MINE, 1, { owner: true }),
    row(OURS, 2, { shared: true, canRename: true, owner: true }),
    row(THEIRS, 3, { shared: true, canRename: false, owner: false }),
  ];
  members = {
    [OURS]: [DANA.userId, MAYA.userId, THEO.userId],
    [THEIRS]: [MAYA.userId, DANA.userId],
    [HANDED]: [DANA.userId, MAYA.userId],
  };
}

test("a conversation somebody else started offers Archive and Leave, never Rename or Delete; one the person started keeps Delete", async () => {
  setUp();
  const { container } = view(`/bot?agent=${OPS}`);
  await waitFor(() => expect(rowButton(container, THEIRS)).toBeTruthy(), {
    timeout: 3000,
  });

  const theirs = await menuOf(container, THEIRS);
  expect(theirs).toContain("archive");
  expect(theirs).toContain("leave");
  expect(theirs).not.toContain("rename");
  expect(theirs).not.toContain("remove");
  act(() => {
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
  });
  await waitFor(() =>
    expect(document.querySelectorAll("[data-action]").length).toBe(0),
  );

  const mine = await menuOf(container, MINE);
  expect(mine).toContain("rename");
  expect(mine).toContain("remove");
  expect(mine).not.toContain("leave");
  expect(document.querySelector('[data-action="remove"]')?.textContent).toBe(
    "Delete",
  );
});

test("Leave asks first, takes the person out with their own id, and the row leaves the list", async () => {
  setUp();
  const { container } = view(`/bot?agent=${OPS}`);
  await waitFor(() => expect(rowButton(container, THEIRS)).toBeTruthy(), {
    timeout: 3000,
  });
  await menuOf(container, THEIRS);
  press("leave");

  const ask = await ui().findByRole("dialog", {
    name: "Leave this conversation?",
  });
  expect(writes).toEqual([]);
  // Cancel keeps them in.
  act(() => ui().getByRole("button", { name: "Cancel" }).click());
  await waitFor(() => expect(ask.isConnected).toBe(false));
  expect(writes).toEqual([]);

  await menuOf(container, THEIRS);
  press("leave");
  await ui().findByRole("dialog", { name: "Leave this conversation?" });
  await waitFor(() =>
    expect(
      ui().getByRole("button", { name: "Leave" }).hasAttribute("disabled"),
    ).toBe(false),
  );
  act(() => ui().getByRole("button", { name: "Leave" }).click());
  await waitFor(() =>
    expect(writes).toEqual([
      ["DELETE", conversationPath(THEIRS, "/members/dana"), undefined],
    ]),
  );
  await waitFor(() => expect(rowButton(container, THEIRS)).toBeNull(), {
    timeout: 3000,
  });
  expect(rowButton(container, MINE)).toBeTruthy();
});

test("owner, not starter: made the owner of a shared conversation somebody else started, the row offers Delete and Leave, and Leave is the People panel's own question", async () => {
  /*
   * Found on staging (2026-12-31): Ines, made the owner of a conversation Morgan started, had Rename
   * and Delete and no Leave, as the menu read `canRename` for who owns it. `owner` is the one field;
   * the People panel marks the same person creator (the group read below).
   */
  setUp();
  conversations = [
    ...conversations,
    row(HANDED, 4, { shared: true, canRename: true, owner: true }),
  ];
  const { container } = view(`/bot?agent=${OPS}`);
  await waitFor(() => expect(rowButton(container, HANDED)).toBeTruthy(), {
    timeout: 3000,
  });
  const handed = await menuOf(container, HANDED);
  expect(handed).toContain("archive");
  expect(handed).toContain("leave");
  expect(handed).toContain("remove");
  expect(ui().getByRole("menuitem", { name: "Delete" })).toBeTruthy();
  expect(ui().queryByRole("menuitem", { name: /everyone/i })).toBeNull();
  press("leave");
  const ask = await ui().findByRole("dialog", {
    name: "Leave this conversation?",
  });
  // The panel's rule and words (leave-conversation.tsx OWNER_CANNOT_LEAVE), from the same dialog.
  await waitFor(() => expect(ask.textContent).toContain("Make owner"));
  expect(
    ui().getByRole("button", { name: "Leave" }).hasAttribute("disabled"),
  ).toBe(true);
  expect(writes).toEqual([]);
});

test("starter, not owner: once the person who started a shared conversation hands it over, the row offers Archive and Leave, never Rename or Delete", async () => {
  setUp();
  // Dana started it and made Maya the owner. `canRename` still says who started it, as the server
  // did before renaming followed the owner: the menu reads `owner`, never `canRename`.
  conversations = [
    ...conversations,
    row(HANDED, 4, { shared: true, canRename: true, owner: false }),
  ];
  const { container } = view(`/bot?agent=${OPS}`);
  await waitFor(() => expect(rowButton(container, HANDED)).toBeTruthy(), {
    timeout: 3000,
  });
  const handed = await menuOf(container, HANDED);
  expect(handed).toContain("archive");
  expect(handed).toContain("leave");
  expect(handed).not.toContain("rename");
  expect(handed).not.toContain("remove");
});

test("a member, not the owner: Archive and Leave, never Rename or Delete", async () => {
  setUp();
  const { container } = view(`/bot?agent=${OPS}`);
  await waitFor(() => expect(rowButton(container, THEIRS)).toBeTruthy(), {
    timeout: 3000,
  });
  const theirs = await menuOf(container, THEIRS);
  expect(theirs).toEqual(expect.arrayContaining(["archive", "leave"]));
  expect(theirs).not.toContain("rename");
  expect(theirs).not.toContain("remove");
});

test("a shared conversation's owner deletes it with the one Delete: it leaves only their list, and the others keep it", async () => {
  /*
   * FOUND ON STAGING (1.5, candidate 337): the owner's menu offered "Delete for everyone", its
   * question said the others lose it too, and afterwards the other person's conversation was gone
   * (404). David's rule is "shared is only for you": in a shared conversation Delete takes only the
   * person who pressed it out, the owner included, and everybody else keeps it.
   */
  setUp();
  const first = view(`/bot?agent=${OPS}`);
  await waitFor(() => expect(rowButton(first.container, OURS)).toBeTruthy(), {
    timeout: 3000,
  });
  const ours = await menuOf(first.container, OURS);
  // The owner leaves too, once they hand it over: Leave asks and says so (Slack, Google Chat).
  expect(ours).toContain("leave");
  // One Delete, the same as every conversation's, and nothing that deletes it for everyone.
  expect(ui().getByRole("menuitem", { name: "Delete" })).toBeTruthy();
  expect(ui().queryByRole("menuitem", { name: /everyone/i })).toBeNull();
  press("remove");

  /*
   * FOUND ON STAGING (1.5, 351): the question said "Delete subthread?" for a group. It names what is
   * deleted, on the web and on the phone alike (shared/conversation-actions.ts, DELETE_BY_KIND).
   */
  const ask = await ui().findByRole("dialog", { name: "Delete group?" });
  expect(within(ask).queryByRole("button", { name: /everyone/i })).toBeNull();
  act(() => within(ask).getByRole("button", { name: "Delete" }).click());
  await waitFor(() =>
    expect(writes).toEqual([["DELETE", conversationPath(OURS), undefined]]),
  );
  // The request asks for nothing beyond the delete.
  expect(deletesAsked).toEqual([""]);
  await waitFor(() => expect(rowButton(first.container, OURS)).toBeNull(), {
    timeout: 3000,
  });
  await waitFor(() =>
    expect(
      document.querySelector("[data-shell-announcer]")?.textContent?.trim(),
    ).toBe("Group deleted."),
  );

  // Read again from the server: the owner no longer has it.
  cleanup();
  queryClient.clear();
  const again = view(`/bot?agent=${OPS}`);
  await waitFor(() => expect(rowButton(again.container, MINE)).toBeTruthy(), {
    timeout: 3000,
  });
  expect(rowButton(again.container, OURS)).toBeNull();

  // Maya, who was in it with them, still has it in her list and may leave it.
  cleanup();
  queryClient.clear();
  me = MAYA.userId;
  const maya = view(`/bot?agent=${OPS}`);
  await waitFor(() => expect(rowButton(maya.container, OURS)).toBeTruthy(), {
    timeout: 3000,
  });
  const hers = await menuOf(maya.container, OURS);
  expect(hers).toContain("leave");
  expect(hers).not.toContain("remove");
});

test("on Home a subthread's row offers Delete and a main chat's row doesn't; Delete asks, deletes it once with a key of its own, takes the row out and says so", async () => {
  /*
   * Found on staging (2026-12-31, rc 239): Home listed a Bot's main chat as a row, and its menu had no
   * Delete, as it must not (sweep Q1). The rows beside it, subthreads the person owns, keep Delete:
   * last, after Archive, as the design's row menu has it (P:8534). Deleting asks "Delete subthread?",
   * then calls the server once, and the list says "Subthread deleted." as the design's does.
   */
  setUp();
  const MAIN = "main_ops";
  conversations = [
    row(MAIN, 0, { main: true, owner: true, canRename: false }),
    ...conversations,
  ];
  const { container } = view("/");
  await waitFor(() => expect(rowButton(container, MINE)).toBeTruthy(), {
    timeout: 3000,
  });
  /*
   * The main chat has no row at all, so no Delete to offer: a list of subthreads never draws one,
   * whatever a server sends (FOUND ON STAGING, 1.5, 244: drawn, it was highlighted as the page open).
   */
  expect(rowButton(container, MAIN)).toBeFalsy();

  const mine = await menuOf(container, MINE);
  expect(mine.at(-2)).toBe("archive");
  expect(mine.at(-1)).toBe("remove");
  press("remove");
  const ask = await ui().findByRole("dialog", { name: "Delete subthread?" });
  // Asking writes nothing; Cancel keeps it.
  expect(writes).toEqual([]);
  act(() => ui().getByRole("button", { name: "Cancel" }).click());
  await waitFor(() => expect(ask.isConnected).toBe(false));
  expect(writes).toEqual([]);
  expect(rowButton(container, MINE)).toBeTruthy();

  await menuOf(container, MINE);
  press("remove");
  await ui().findByRole("dialog", { name: "Delete subthread?" });
  act(() => ui().getByRole("button", { name: "Delete" }).click());
  await waitFor(() =>
    expect(writes).toEqual([["DELETE", conversationPath(MINE), undefined]]),
  );
  expect(keys).toHaveLength(1);
  expect(keys[0]).toBeTruthy();
  await waitFor(() => expect(rowButton(container, MINE)).toBeNull(), {
    timeout: 3000,
  });
  await waitFor(() =>
    expect(
      document.querySelector("[data-shell-announcer]")?.textContent?.trim(),
    ).toBe("Subthread deleted."),
  );
  expect(rowButton(container, MAIN)).toBeFalsy();
  // Once: nothing wrote again after it went.
  expect(writes).toHaveLength(1);
});

test("Start a group starts a shared conversation with this Bot, the people and Bots ticked, and opens it", async () => {
  setUp();
  let open = true;
  const { router } = view("/channel/mine_plain", () => (
    <StartGroupDialog
      bot={{ id: OPS, name: "Operations" }}
      from={MINE}
      onOpenChange={(next) => {
        open = next;
      }}
      open={open}
    />
  ));
  const form = await ui().findByRole("dialog", { name: "Start a group" });
  expect(form.textContent).toContain(
    "Start a separate conversation with Operations. Your messages here stay private.",
  );
  const start = ui().getByRole("button", { name: "Start group" });
  expect(start.hasAttribute("disabled")).toBe(true);

  // The person themselves is never offered; the Bot they're with isn't either.
  await ui().findByRole("checkbox", { name: "Maya" });
  expect(ui().queryByRole("checkbox", { name: "Dana" })).toBeNull();
  expect(ui().queryByRole("checkbox", { name: "Operations" })).toBeNull();

  act(() => ui().getByRole("checkbox", { name: "Maya" }).click());
  act(() => ui().getByRole("checkbox", { name: "Success" }).click());
  await waitFor(() => expect(start.hasAttribute("disabled")).toBe(false));
  act(() => start.click());

  await waitFor(() =>
    expect(writes).toEqual([
      [
        "POST",
        CONVERSATIONS_PATH,
        {
          botIds: [OPS, SUCCESS],
          shared: true,
          people: [MAYA.email],
          startedFrom: MINE,
        },
      ],
    ]),
  );
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/group/started_group"),
  );
  expect(open).toBe(false);
});
