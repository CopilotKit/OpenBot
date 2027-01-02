import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// The browser's IndexedDB, to the spec: where the files held for a draft are kept.
import "fake-indexeddb/auto";
import type { SaveVoiceSessionInput } from "@openbot/shared/voice-session";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PersonBoundary } from "@/components/auth/person-boundary";
import type { ComposerDraft } from "@/components/channels/composer/draft";
import {
  conversationDraftKey,
  putWordsInBox,
  savedDraftKey,
  saveHeldFiles,
} from "@/components/channels/composer/saved-draft";
import { ConversationView } from "@/components/channels/conversation-view";
import { Toaster } from "@/components/ui/toast";
import { pagePerson, samePersonAfterRenewal } from "@/lib/auth/person-change";
import { authKeys } from "@/lib/auth/queries";
import { noteFailure, recentFailures } from "@/lib/bug-reports/recent-failures";
import { client, REQUESTS_AT_ONCE } from "@/lib/client";
import { keepTranscript, keptTranscript } from "@/lib/copilot/kept-transcripts";
import { startRun, turnAsked } from "@/lib/copilot/start-run";
import { apiUrl, configureEmbed, resetEmbedForTests } from "@/lib/embed/config";
import {
  EMBED_SESSION_PATH,
  EMBED_UNCONFIRMED_MESSAGE,
  embedSessionDeps,
  renewEmbedSession,
} from "@/lib/embed/session";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { rememberVoiceCall } from "@/lib/voice/outbox";
import { queryClient } from "@/query-client";
import { Route as AuthedRoute } from "@/routes/_authed";
import { OrganizationsServed } from "./organizations-served";
import { nativeFetch, pageFetch } from "./page-fetch";
import { settleReactWork } from "./settle-react-work";

/**
 * EMBEDDED, THE HOST SWITCHING PEOPLE NEVER HANDS ONE PERSON'S WORDS TO THE NEXT.
 *
 * Embedded, the person is signed in to the host app, and OpenBot trades the host's assertion for a
 * session with no page load (`renewEmbedSession`). A host that switches people without loading the
 * page again (Ann signs out of the host, Ben signs in) leaves OpenBot's page as it was, and OpenBot's
 * own sign-out never runs. When Ann's session is refused, the renewal trades the host's assertion,
 * which is Ben's now. Before, a request of Ann's refused that way was sent again under Ben's session,
 * her queued words with it; her queue was on his screen; her conversations and lists stayed in the
 * cache, there for up to a minute as who was signed in.
 *
 * Keeping a person's words under the person (`personalMemory`) keeps them off the next person's
 * screen; the rest of what the page kept for the last person (the failed requests a bug report
 * sends, the replies waiting to be announced, the folds they opened) went on as the next one's too.
 * So a different person answered as signed in forgets the page, as a reload would.
 *
 * Against a real HTTP server standing in for OpenBot, the real gate, the real renewal, the real
 * client, and the real conversation view, composer and queue. Nothing reads who is signed in again
 * by hand: only what the app does on its own.
 */

const SHARED = "shared-conversation";
/** The conversation's own queue, as its screen names it (channel-chat.tsx). */
const KEY = `conversation:${SHARED}`;
const MESSAGES = `/api/v2/organizations/org_acme/conversations/${SHARED}/messages`;
const ANNS_WORDS = "Ann's private correction: use the Q3 numbers.";

const NativeResponse = globalThis.Response;
let openbot: ReturnType<typeof Bun.serve>;
/** Who the host app has signed in: its assertion names them. */
let hostPerson: "ann" | "ben";
/** Whose OpenBot session the browser holds, or none (it ran out, or there never was one). */
let session: "ann" | "ben" | null;
/** Every message OpenBot took, and whose session it came under. */
let received: { as: "ann" | "ben"; text: string }[];
/** OpenBot never answers who is signed in (a 500 every time). */
let whoFails: boolean;
/** OpenBot is slow to say who is signed in: held with the other slow answers. */
let whoHeld: boolean;
const WHO = "/api/v2/organizations/org_acme/people/me";
const RUNTIME = "/api/copilotkit";
/** Answers OpenBot is slow to give: held until `answerHeld`, as the session they came under. */
let held: (() => void)[];
const SLOW = "/api/v2/organizations/org_acme/slow";
const LATE_WORDS = "Ann's second note, refused late.";
const ANNS_DRAFT = "Ann's unsent draft about the board meeting.";
const ANNS_CALL = "Ann said on a call: the offer is 120.";

function answerHeld() {
  for (const go of held.splice(0)) go();
}

const organizations = new OrganizationsServed([
  { id: "org_acme", slug: "acme", name: "Acme", role: "member" },
]);

const PEOPLE = {
  ann: { id: "person-ann", email: "ann@example.com", name: "Ann Lee" },
  ben: { id: "person-ben", email: "ben@example.com", name: "Ben Ito" },
};

async function answer(request: Request): Promise<Response> {
  const page = organizations.answer(request);
  const path = new URL(request.url).pathname;
  if (path === EMBED_SESSION_PATH) {
    const { assertion } = (await request.json()) as { assertion: string };
    session = assertion === "assertion-ben" ? "ben" : "ann";
    return NativeResponse.json({}, { status: 201 });
  }
  // The session the request came with: a slow answer is still the one it arrived under.
  const as = session;
  const body =
    request.method === "POST"
      ? ((await request.json()) as { text: string })
      : undefined;
  if (path === SLOW || body?.text === LATE_WORDS || (path === WHO && whoHeld))
    await new Promise<void>((go) => held.push(go));
  if (as === null)
    return NativeResponse.json(
      { status: 401, code: "UNAUTHENTICATED", detail: "Sign in to OpenBot." },
      { status: 401, headers: { "content-type": "application/problem+json" } },
    );
  if (path === SLOW) return NativeResponse.json({});
  // A message, and a Bot's run carrying one (the runtime's own request, past the client).
  if ((path === MESSAGES || path === RUNTIME) && body) {
    received.push({ as, text: body.text });
    return NativeResponse.json({}, { status: 201 });
  }
  if (path === WHO && whoFails)
    return NativeResponse.json(
      { status: 500, code: "INTERNAL", detail: "Something went wrong." },
      { status: 500, headers: { "content-type": "application/problem+json" } },
    );
  if (page) return NativeResponse.json(page);
  if (path === WHO)
    return NativeResponse.json({
      person: {
        ...PEOPLE[as],
        needsName: false,
        image: null,
        role: "member",
        onboarding: null,
      },
      openbotVersion: null,
    });
  if (path === "/api/v2/organizations/org_acme/shortened-tool-names")
    return NativeResponse.json({ names: {} });
  if (path === "/api/v2/organizations/org_acme/people/me/terms")
    return NativeResponse.json({
      current: null,
      accepted: null,
      acceptanceNeeded: false,
    });
  return NativeResponse.json(
    { status: 404, code: "NOT_FOUND", detail: "Not found." },
    { status: 404, headers: { "content-type": "application/problem+json" } },
  );
}

beforeAll(() => {
  openbot = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer });
  GlobalRegistrator.register({ url: `http://127.0.0.1:${openbot.port}/` });
});
beforeEach(() => {
  embedSessionDeps.retryDelayMs = 0;
  hostPerson = "ann";
  session = null;
  received = [];
  whoFails = false;
  whoHeld = false;
  held = [];
  setCurrentOrganization(undefined);
  queryClient.clear();
  globalThis.fetch = pageFetch();
  configureEmbed({
    apiBaseUrl: `http://127.0.0.1:${openbot.port}`,
    // One function for the host's whole life: it vouches for whoever the host has signed in now.
    getAssertion: async () => `assertion-${hostPerson}`,
  });
});
afterEach(async () => {
  answerHeld();
  cleanup();
  resetEmbedForTests();
  await settleReactWork();
  queryClient.clear();
  globalThis.fetch = nativeFetch;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
  openbot.stop(true);
  setCurrentOrganization("default");
});

/** The signed-in gate, as a visit (or `SignedOutWatch` finding the session gone) runs it. */
async function runGate(): Promise<void> {
  const { beforeLoad } = AuthedRoute.options as unknown as {
    beforeLoad: (args: unknown) => Promise<unknown>;
  };
  // What the gates after sign-in decide is not this test's: only who is signed in is.
  await beforeLoad({
    context: { queryClient },
    location: { pathname: "/", href: "/" },
    preload: false,
  }).catch(() => undefined);
}

function signedInNow(): string | undefined {
  return queryClient.getQueryData<{ id: string }>(authKeys.currentUser())?.id;
}

/** A message sent as the app sends one: through the one client, refused and renewed as it would be. */
async function send(draft: ComposerDraft): Promise<void> {
  await client(MESSAGES, { method: "POST", body: { text: draft.text } });
}

/**
 * The runtime as the SDK reaches it: its own request, with the session's cookie, past the one client.
 * It answers as the SDK's does, whatever became of the run.
 */
const runtime = {
  runAgent: async ({ text }: { text: string }) => {
    await fetch(apiUrl(RUNTIME), {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
    });
  },
};

/** A message sent as a Bot's turn: the run carries the words, started as the app starts one. */
async function runTurn(draft: ComposerDraft): Promise<void> {
  const askedIn = turnAsked();
  await startRun(runtime, { text: draft.text }, askedIn);
}

function Conversation({
  pending,
  onSubmit = send,
}: {
  pending: boolean;
  onSubmit?: (draft: ComposerDraft) => Promise<void>;
}) {
  return (
    <ConversationView
      channelId={SHARED}
      queueKey={KEY}
      messages={[]}
      onSubmit={onSubmit}
      pending={pending}
      queueWhileBusy
    />
  );
}

/** What the message box holds now, read afresh: the box is drawn again as a send ends. */
function boxText(screen: ReturnType<typeof render>): string {
  return screen.getByRole("textbox", { name: "Message" }).textContent ?? "";
}

/** Ann, signed in through the gate, queues her words in the conversation she shares with Ben. */
async function annQueues() {
  await runGate();
  expect(signedInNow()).toBe("person-ann");
  const screen = render(<Conversation pending />);
  const user = userEvent.setup({ document: screen.container.ownerDocument });
  await user.type(screen.getByRole("textbox", { name: "Message" }), ANNS_WORDS);
  await user.click(screen.getByRole("button", { name: "Queue message" }));
  await waitFor(() =>
    expect(
      screen.container.querySelector("[aria-label^='Remove queued message']"),
    ).not.toBeNull(),
  );
  return screen;
}

test("a request of the last person's refused as the host switched people is never sent again as the next one", async () => {
  const screen = await annQueues();

  // Ann signs out of the host and Ben signs in to it; the page stays, and Ann's session has ended.
  hostPerson = "ben";
  session = null;
  // Her Bot's turn ends on her screen: her queue goes out, is refused, and the session is renewed.
  screen.rerender(<Conversation pending={false} />);
  await waitFor(() => expect(session).toBe("ben"));
  await settleReactWork();

  expect(received.filter((message) => message.as === "ben")).toEqual([]);
  expect(JSON.stringify(received)).not.toContain(ANNS_WORDS);
});

test("a host that switches people without a page load leaves the next one nothing of the last one's", async () => {
  const ann = await annQueues();
  // What Ann's screens read and showed: her conversations, and one she had open.
  queryClient.setQueryData(["ann's lists"], [{ title: "Ann's private plan" }]);
  keepTranscript("ann-thread", [
    { id: "m1", role: "user", content: "Ann's private plan" },
  ]);
  ann.unmount();

  hostPerson = "ben";
  session = null;
  // The next thing the page asks of OpenBot is refused, and renews the session, as Ben's now.
  await client("/api/v2/organizations/org_acme/conversations").catch(
    () => undefined,
  );
  expect(session as string | null).toBe("ben");
  // And the refusal sends the page through the gate (`SignedOutWatch`).
  await runGate();
  expect(signedInNow()).toBe("person-ben");

  expect(queryClient.getQueryData(["ann's lists"])).toBeUndefined();
  expect(keptTranscript("ann-thread")).toBeNull();
  const ben = render(<Conversation pending />);
  await waitFor(() =>
    expect(ben.getByRole("textbox", { name: "Message" })).not.toBeNull(),
  );
  expect(
    ben.container.querySelector("[aria-label^='Remove queued message']"),
  ).toBeNull();
  expect(ben.container.textContent).not.toContain(ANNS_WORDS);
});

test("a write that names its person is resent only as them, though the page was loaded again since", async () => {
  // A loaded page: nobody answered on it yet, and the session is Ben's.
  session = "ben";
  setCurrentOrganization("org_acme");
  expect(pagePerson()).toBeUndefined();
  // A write kept from before the load, noted as Ann's, is not Ben's to send.
  expect(await samePersonAfterRenewal("person-ann")).toBe(false);
  expect(await samePersonAfterRenewal("person-ben")).toBe(true);
});

/** Ann signed in through the gate; her session then ends, and the host has Ben signed in. */
async function annThenHostHasBen() {
  await runGate();
  expect(signedInNow()).toBe("person-ann");
  hostPerson = "ben";
  session = null;
}

/** Ann's words, sent as the app sends them; what became of them is not this helper's to say. */
function annSends(text: string): Promise<unknown> {
  return client(MESSAGES, { method: "POST", body: { text } }).catch(
    (error: unknown) => error,
  );
}

test("a refusal of the last person's that arrives after the switch is never sent again as the next one", async () => {
  await annThenHostHasBen();
  // Sent under her session as it ended; OpenBot answers it only later.
  const late = annSends(LATE_WORDS);
  await waitFor(() => expect(held.length).toBe(1));
  // Her next write is refused now, and the renewal finds Ben: the page becomes his.
  await annSends(ANNS_WORDS);
  expect(session as string | null).toBe("ben");
  // Then the late refusal arrives.
  answerHeld();
  await late;
  await settleReactWork();

  expect(received.filter((message) => message.as === "ben")).toEqual([]);
});

test("when OpenBot never says who is signed in, nothing is forgotten on a guess and a later refusal is still not sent", async () => {
  await annThenHostHasBen();
  whoFails = true;
  const late = annSends(LATE_WORDS);
  await waitFor(() => expect(held.length).toBe(1));
  await annSends(ANNS_WORDS);
  answerHeld();
  await late;
  await settleReactWork();

  expect(received.filter((message) => message.as === "ben")).toEqual([]);
  // Still Ann's page: nothing of hers was forgotten on a read that failed.
  expect(pagePerson()).toBe("person-ann");
});

test("a request of the last person's still waiting its turn as the host switches people is never sent", async () => {
  await annThenHostHasBen();
  // Every place taken by Ann's slow reads, sent while her session was good.
  session = "ann";
  const slow = Array.from({ length: REQUESTS_AT_ONCE }, () =>
    client(SLOW).catch(() => undefined),
  );
  await waitFor(() => expect(held.length).toBe(REQUESTS_AT_ONCE));
  // Her message waits its turn behind them.
  const waiting = annSends(ANNS_WORDS);
  // Her session ends; the page renews it (a socket refused, the gate), and it is Ben's.
  session = null;
  const renewing = renewEmbedSession();
  await waitFor(() => expect(session as string | null).toBe("ben"));
  // Places free up.
  answerHeld();
  await Promise.all([renewing, waiting, ...slow]);
  await settleReactWork();

  expect(received.filter((message) => message.as === "ben")).toEqual([]);
});

test("words held while OpenBot never says who is signed in stay in the box, unsent, and the person is told", async () => {
  await runGate();
  session = null;
  whoFails = true;
  const screen = render(
    <>
      <Conversation pending={false} />
      <Toaster />
    </>,
  );
  const user = userEvent.setup({ document: screen.container.ownerDocument });
  const box = screen.getByRole("textbox", { name: "Message" });
  await user.type(box, ANNS_WORDS);
  await user.click(screen.getByRole("button", { name: "Send message" }));

  await waitFor(() =>
    expect(screen.baseElement.ownerDocument.body.textContent ?? "").toContain(
      EMBED_UNCONFIRMED_MESSAGE,
    ),
  );
  await waitFor(() => expect(boxText(screen)).toContain(ANNS_WORDS));
  expect(received).toEqual([]);
});

test("a Bot's run asked for while the renewal finds out who is signed in is never started as the next person", async () => {
  await annThenHostHasBen();
  whoHeld = true;
  // A socket refused, or the gate: the session is renewed, and it is Ben's.
  const renewing = renewEmbedSession();
  await waitFor(() => expect(held.length).toBe(1));
  expect(session as string | null).toBe("ben");
  // Ann's turn is asked for before the page knows.
  const run = runTurn({ text: ANNS_WORDS } as ComposerDraft).catch(
    (error: unknown) => error,
  );
  whoHeld = false;
  answerHeld();
  await renewing;
  await run;
  await settleReactWork();

  expect(received.filter((message) => message.as === "ben")).toEqual([]);
});

test("a Bot's run held while OpenBot never says who is signed in leaves its words in the box, and the person is told", async () => {
  await runGate();
  session = null;
  whoHeld = true;
  whoFails = true;
  const renewing = renewEmbedSession();
  await waitFor(() => expect(held.length).toBe(1));
  const screen = render(
    <>
      <Conversation pending={false} onSubmit={runTurn} />
      <Toaster />
    </>,
  );
  const user = userEvent.setup({ document: screen.container.ownerDocument });
  const box = screen.getByRole("textbox", { name: "Message" });
  await user.type(box, ANNS_WORDS);
  await user.click(screen.getByRole("button", { name: "Send message" }));
  whoHeld = false;
  answerHeld();
  await renewing;

  await waitFor(() =>
    expect(screen.baseElement.ownerDocument.body.textContent ?? "").toContain(
      EMBED_UNCONFIRMED_MESSAGE,
    ),
  );
  await waitFor(() => expect(boxText(screen)).toContain(ANNS_WORDS));
  expect(received).toEqual([]);
});

/** Whether any store of this browser's holds `words`: its local and its tab's storage. */
function storedAnywhere(words: string): boolean {
  for (const store of [localStorage, sessionStorage])
    for (let index = 0; index < store.length; index++) {
      const key = store.key(index);
      if (key !== null && (store.getItem(key) ?? "").includes(words))
        return true;
    }
  return false;
}

test("words of the last person's refused as the host switched people go to no one: not sent, not in the box, not kept", async () => {
  await runGate();
  const screen = render(
    <PersonBoundary>
      <Conversation pending={false} />
    </PersonBoundary>,
  );
  const user = userEvent.setup({ document: screen.container.ownerDocument });
  await user.type(screen.getByRole("textbox", { name: "Message" }), ANNS_WORDS);
  // What this device keeps under Ann: a draft in another conversation, a call not saved yet.
  expect(
    putWordsInBox(conversationDraftKey("anns-other-conversation"), ANNS_DRAFT),
  ).toBe(true);
  expect(
    rememberVoiceCall({
      id: "anns-call",
      channelId: "anns-other-conversation",
      anchorMessageId: null,
      startedAt: new Date(Date.now() - 60_000).toISOString(),
      endedAt: new Date().toISOString(),
      transcript: [{ id: "t1", role: "user", text: ANNS_CALL }],
    } as unknown as SaveVoiceSessionInput),
  ).toBe(true);
  expect(storedAnywhere(ANNS_DRAFT)).toBe(true);
  expect(storedAnywhere(ANNS_CALL)).toBe(true);
  // Ann's session ends and the host has Ben signed in; she presses Send.
  hostPerson = "ben";
  session = null;
  await user.click(screen.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(session as string | null).toBe("ben"));
  await waitFor(() => expect(pagePerson()).toBe("person-ben"));
  await settleReactWork();

  expect(received.filter((message) => message.as === "ben")).toEqual([]);
  await waitFor(() => expect(boxText(screen)).not.toContain(ANNS_WORDS));
  // Nothing of Ann's is left on the device Ben uses now, drafts and calls included.
  await waitFor(() => expect(storedAnywhere(ANNS_DRAFT)).toBe(false));
  expect(storedAnywhere(ANNS_WORDS)).toBe(false);
  expect(storedAnywhere(ANNS_CALL)).toBe(false);
});

test("the same person renewed keeps what they queued, and what was refused is sent once renewed", async () => {
  const screen = await annQueues();

  // Her session runs out; the host vouches for her again.
  session = null;
  screen.rerender(<Conversation pending={false} />);
  await waitFor(() =>
    expect(received).toEqual([{ as: "ann", text: ANNS_WORDS }]),
  );
  expect(signedInNow()).toBe("person-ann");
});

test("a host that switches people without a page load never shows the next one what the last one queued", async () => {
  await runGate();
  expect(signedInNow()).toBe("person-ann");
  const ann = render(
    <ConversationView
      channelId={SHARED}
      queueKey={KEY}
      messages={[]}
      onSubmit={async () => {}}
      pending
      queueWhileBusy
    />,
  );
  const user = userEvent.setup({ document: ann.container.ownerDocument });
  await user.type(ann.getByRole("textbox", { name: "Message" }), ANNS_WORDS);
  await user.click(ann.getByRole("button", { name: "Queue message" }));
  await waitFor(() =>
    expect(
      ann.container.querySelector("[aria-label^='Remove queued message']"),
    ).not.toBeNull(),
  );
  ann.unmount();

  // Ann signs out of the host and Ben signs in to it; the page stays. Her OpenBot session ends.
  hostPerson = "ben";
  session = null;
  // The next read of who is signed in is refused and renews with the host's assertion (lib/client.ts),
  // which is Ben's now: not sent again as him, and the refusal sends the page through the gate.
  await queryClient.refetchQueries({ queryKey: authKeys.currentUser() });
  await runGate();
  expect(signedInNow()).toBe("person-ben");

  const sent: string[] = [];
  const onSubmit = async (draft: ComposerDraft) => {
    sent.push(draft.text);
  };
  const ben = render(
    <ConversationView
      channelId={SHARED}
      queueKey={KEY}
      messages={[]}
      onSubmit={onSubmit}
      pending
      queueWhileBusy
    />,
  );
  await waitFor(() =>
    expect(ben.getByRole("textbox", { name: "Message" })).not.toBeNull(),
  );
  expect(
    ben.container.querySelector("[aria-label^='Remove queued message']"),
  ).toBeNull();
  expect(ben.container.textContent).not.toContain(ANNS_WORDS);

  // His turn ends: nothing of Ann's goes with it.
  ben.rerender(
    <ConversationView
      channelId={SHARED}
      queueKey={KEY}
      messages={[]}
      onSubmit={onSubmit}
      queueWhileBusy
    />,
  );
  await settleReactWork();
  expect(sent).toEqual([]);
});

/** The conversation events sockets the page opened, as a browser's: connecting until closed. */
class EventsSocket {
  static made: EventsSocket[] = [];
  readyState = 0;
  closed = false;
  onopen = null;
  onclose = null;
  constructor(readonly url: string) {
    EventsSocket.made.push(this);
  }
  addEventListener() {}
  removeEventListener() {}
  close() {
    this.closed = true;
    this.readyState = 3;
  }
  send() {}
}

test("a host that switches people without a page load forgets what the page kept for the last one", async () => {
  const PageWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = EventsSocket as unknown as typeof WebSocket;
  EventsSocket.made = [];
  await runGate();
  expect(signedInNow()).toBe("person-ann");
  // The gate opened the conversation events socket for her, on her session, before her page's reads.
  const annsSocket = EventsSocket.made.at(-1);
  expect(annsSocket?.closed).toBe(false);
  // A request of Ann's failed, about a conversation only she is in: kept for her bug report.
  const annsRequest =
    "/api/v2/organizations/org_acme/conversations/anns-private-conversation/messages";
  noteFailure({
    at: Date.now(),
    method: "GET",
    path: annsRequest,
    status: 500,
  });
  expect(recentFailures().map((failure) => failure.path)).toContain(
    annsRequest,
  );

  hostPerson = "ben";
  session = null;
  await queryClient.refetchQueries({ queryKey: authKeys.currentUser() });
  await runGate();
  expect(signedInNow()).toBe("person-ben");

  // Ben's bug report carries nothing of Ann's.
  expect(recentFailures().map((failure) => failure.path)).not.toContain(
    annsRequest,
  );
  // Nor does he hear what her socket carried: it closed as he was answered, and he has his own.
  expect(annsSocket?.closed).toBe(true);
  expect(EventsSocket.made.filter((socket) => !socket.closed)).toHaveLength(1);
  globalThis.WebSocket = PageWebSocket;
});

/** The keys of the files held for drafts, as this browser's IndexedDB keeps them. */
function heldFileKeys(): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open("openbot-composer-drafts", 1);
    opening.onupgradeneeded = () => {
      opening.result.createObjectStore("held-files");
    };
    opening.onerror = () => reject(opening.error);
    opening.onsuccess = () => {
      const database = opening.result;
      const reading = database
        .transaction("held-files", "readonly")
        .objectStore("held-files")
        .getAllKeys();
      reading.onsuccess = () => {
        database.close();
        resolve(reading.result.map(String));
      };
      reading.onerror = () => {
        database.close();
        reject(reading.error);
      };
    };
  });
}

test("the files the last person held for a draft leave the device when the host switches people", async () => {
  await runGate();
  expect(signedInNow()).toBe("person-ann");
  // Ann picked a file for a draft in a conversation of hers: kept on the device for a reload.
  const annsHeld = savedDraftKey(
    conversationDraftKey("anns-other-conversation"),
  );
  if (annsHeld === undefined) throw new Error("no key for Ann's draft");
  saveHeldFiles(annsHeld, [
    new File(["Ann's offer letter"], "offer.txt", { type: "text/plain" }),
  ]);
  await waitFor(async () => expect(await heldFileKeys()).toContain(annsHeld));

  hostPerson = "ben";
  session = null;
  await queryClient.refetchQueries({ queryKey: authKeys.currentUser() });
  await runGate();
  expect(signedInNow()).toBe("person-ben");

  await waitFor(async () =>
    expect(await heldFileKeys()).not.toContain(annsHeld),
  );
});

test("the same person renewed again keeps what they queued", async () => {
  await runGate();
  const ann = render(
    <ConversationView
      channelId={SHARED}
      queueKey={KEY}
      messages={[]}
      onSubmit={async () => {}}
      pending
      queueWhileBusy
    />,
  );
  const user = userEvent.setup({ document: ann.container.ownerDocument });
  await user.type(ann.getByRole("textbox", { name: "Message" }), ANNS_WORDS);
  await user.click(ann.getByRole("button", { name: "Queue message" }));
  await waitFor(() =>
    expect(
      ann.container.querySelector("[aria-label^='Remove queued message']"),
    ).not.toBeNull(),
  );
  ann.unmount();

  // Her session runs out and the host vouches for her again.
  session = null;
  await queryClient.refetchQueries({ queryKey: authKeys.currentUser() });
  expect(signedInNow()).toBe("person-ann");

  const again = render(
    <ConversationView
      channelId={SHARED}
      queueKey={KEY}
      messages={[]}
      onSubmit={async () => {}}
      pending
      queueWhileBusy
    />,
  );
  await waitFor(() =>
    expect(
      again.container.querySelector("[aria-label^='Remove queued message']"),
    ).not.toBeNull(),
  );
});
