/**
 * OPENBOT BUSY IS SAID CALMLY, WITH ITS OWN TRY AGAIN, WHEREVER IT LANDS, AND NEVER AS SOMETHING ELSE.
 *
 * A refusal that means "not now" (429, too many requests) lands on one shared path
 * (lib/load-failure.tsx, `HeldNotice`): the server's sentence in muted type, as news, with Try again.
 * Claude's capacity message says it is not an outage and to try again soon; ChatGPT's voice says it
 * is temporarily unavailable and to start it again. FOUND IN REVIEW, 2 JAN 2027, two places where it
 * was something else:
 *
 * - Call: the saved calls' read, context the call can do without, was refused busy, and the call
 *   ended at once.
 * - A conversation looked for in the person's other organizations: an organization refusing busy was
 *   counted as not having it, so the page said the conversation was deleted.
 *
 * A file opened while OpenBot was busy said so calmly already, but with no way to ask again: it now
 * goes through the same path, with Try again.
 *
 * The app's own query client and transport, with a stand-in `fetch` answering as the server does. The
 * voice provider's connection is a stand-in: no provider answers here.
 */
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
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { type ReactNode, useSyncExternalStore } from "react";
import {
  ConversationGone,
  ConversationHeld,
  heldLooking,
  useConversationElsewhere,
} from "@/components/channels/conversation-gone";
import { FileViewer } from "@/components/channels/file-viewer";
import { VoiceCallWidget } from "@/components/channels/voice-call-widget";
import { ClientError } from "@/lib/client";
import { deploymentKeys } from "@/lib/deployment/queries";
import { BUSY } from "@/lib/load-failure";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { organizationKeys } from "@/lib/organizations/queries";
import { earlierCallsContext } from "@/lib/voice/archive";
import { VoiceSession } from "@/lib/voice/session";
import type { VoiceConnection } from "@/lib/voice/types";
import type { useVoiceCall } from "@/lib/voice/use-voice-call";
import { queryClient } from "@/query-client";
import { nativeFetch } from "./page-fetch";
import { settleReactWork } from "./settle-react-work";

const NativeResponse = globalThis.Response;
const HERE = "org_here";
const THERE = "org_there";

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});
afterEach(async () => {
  cleanup();
  globalThis.fetch = nativeFetch;
  await settleReactWork();
  queryClient.clear();
});
afterAll(async () => {
  setCurrentOrganization(undefined);
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

/** The server: `answer` says what each path gets, by its path. Counted by path. */
function serve(answer: (path: string) => Response) {
  const asked = new Map<string, number>();
  globalThis.fetch = Object.assign(
    (input: Parameters<typeof fetch>[0]) => {
      const path = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost",
      ).pathname;
      asked.set(path, (asked.get(path) ?? 0) + 1);
      return Promise.resolve(answer(path));
    },
    { preconnect: () => undefined },
  );
  return asked;
}

/** Refused as too many requests, with no sentence of its own: the app says {@link BUSY}. */
const busy = () =>
  new NativeResponse(null, { status: 429, headers: { "Retry-After": "1" } });
const notFound = () =>
  NativeResponse.json(
    { error: "Not found.", code: "NOT_FOUND" },
    { status: 404 },
  );

/** The voice provider's connection: no provider answers in a test. */
function providerConnection(): VoiceConnection {
  return {
    stream: new EventTarget() as MediaStream,
    send() {},
    mute() {},
    close() {},
  };
}

test("a call whose earlier calls are refused as busy starts without them, at once", async () => {
  setCurrentOrganization(HERE);
  const asked = serve((path) =>
    path.includes("/voice") ? busy() : notFound(),
  );
  const session = new VoiceSession({
    channelId: "talk",
    connect: async () => providerConnection(),
    askAgent: async () => "",
    // What the conversation's call starts from (channel-chat.tsx).
    context: () => earlierCallsContext("talk"),
  });
  try {
    await session.start();
    expect(session.getSnapshot().phase).toBe("connected");
    // Asked once: the call neither waits on it nor ends over it.
    expect([...asked.values()].reduce((sum, count) => sum + count, 0)).toBe(1);
  } finally {
    session.end();
  }
});

function draw(page: ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => page }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

/** The call's panel, as the conversation draws it, for a session. */
function CallPanel({ session }: { session: VoiceSession }) {
  const state = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot,
  );
  const call = {
    session,
    state,
    minimized: false,
    setMinimized: () => undefined,
    active: state.phase === "connecting" || state.phase === "connected",
    available: true,
    supported: true,
    open: () => undefined,
  } satisfies ReturnType<typeof useVoiceCall>;
  return (
    <VoiceCallWidget
      avatarSeed={null}
      call={call}
      finish={null}
      name="Ledger"
      taskRunning={false}
    />
  );
}

test("a call refused as busy says so calmly, with its own Try again, which calls again", async () => {
  setCurrentOrganization(HERE);
  serve(() => notFound());
  let refused = true;
  let connects = 0;
  const session = new VoiceSession({
    channelId: "talk",
    connect: async () => {
      connects += 1;
      // The server turns the call down while it is busy, as it does any request.
      if (refused) throw new ClientError("Too many requests.", 429);
      return providerConnection();
    },
    askAgent: async () => "",
    context: () => "",
  });
  try {
    const view = draw(<CallPanel session={session} />);
    await session.start();
    const held = await waitFor(() => {
      const found = view.container.querySelector<HTMLElement>("[data-held]");
      if (!found) throw new Error("No calm hold yet");
      return found;
    });
    expect(held.getAttribute("role")).toBe("status");
    expect(held.textContent).toContain(BUSY);
    // News, not a failure: nothing in the call is an alert.
    expect(view.queryByRole("alert")).toBeNull();

    refused = false;
    fireEvent.click(within(held).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(session.getSnapshot().phase).toBe("connected"));
    expect(connects).toBe(2);
  } finally {
    session.end();
  }
});

test("a file opened while OpenBot is busy says so calmly, with its own Try again, which shows the file", async () => {
  setCurrentOrganization(HERE);
  let refusing = true;
  serve((path) =>
    path.includes("/attachments/notes")
      ? refusing
        ? busy()
        : new NativeResponse("The notes themselves.", {
            headers: { "Content-Type": "text/plain" },
          })
      : notFound(),
  );
  const view = draw(
    <FileViewer
      file={{
        name: "notes.txt",
        mimeType: "text/plain",
        url: "/api/attachments/notes",
      }}
      open
    />,
  );
  const held = await waitFor(() => {
    const found = document.querySelector<HTMLElement>("[data-held]");
    if (!found) throw new Error("No calm hold yet");
    return found;
  });
  expect(held.getAttribute("role")).toBe("status");
  expect(held.textContent).toContain(BUSY);
  expect(view.queryByRole("alert")).toBeNull();

  refusing = false;
  fireEvent.click(within(held).getByRole("button", { name: "Try again" }));
  expect(await view.findByText("The notes themselves.")).toBeTruthy();
});

/** A conversation's page, for an address the organization the person works in answered 404 for. */
function NotHere({ channelId }: { channelId: string }) {
  const notHere = useConversationElsewhere(
    channelId,
    new ClientError("Not found.", 404),
  );
  // As the conversation's route draws it (routes/_authed/_app/channel/$channelId.tsx).
  if (notHere === "gone") return <ConversationGone />;
  if (heldLooking(notHere)) return <ConversationHeld notHere={notHere} />;
  return null;
}

test("a conversation looked for in the person's other organizations while one is busy is never said to be deleted", async () => {
  setCurrentOrganization(HERE);
  queryClient.setQueryData(deploymentKeys.redesign(HERE), false);
  // The person's organizations, as the app holds them.
  queryClient.setQueryDefaults(organizationKeys.mine(), {
    staleTime: Number.POSITIVE_INFINITY,
  });
  queryClient.setQueryData(organizationKeys.mine(), {
    organizations: [
      { id: HERE, name: "Here" },
      { id: THERE, name: "There" },
    ],
    canCreate: false,
    currentId: HERE,
  } as never);
  let refusing = true;
  const asked = serve((path) =>
    path === `/api/v2/organizations/${THERE}/conversations/away` && refusing
      ? busy()
      : notFound(),
  );
  const view = draw(<NotHere channelId="away" />);

  const held = await view.findByRole("status");
  expect(held.textContent).toContain(BUSY);
  expect(view.queryByText("This conversation was deleted")).toBeNull();

  // Asked again once it answers: now it doesn't have it either, and only then is it said to be gone.
  refusing = false;
  fireEvent.click(within(held).getByRole("button", { name: "Try again" }));
  expect(
    await view.findByRole("heading", { name: "This conversation was deleted" }),
  ).toBeTruthy();
  expect(asked.get(`/api/v2/organizations/${THERE}/conversations/away`)).toBe(
    2,
  );
});
