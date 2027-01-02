import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComposerDraft } from "@/components/channels/composer/draft";
import { ConversationView } from "@/components/channels/conversation-view";
import { ListOrganizationsResponse } from "@/lib/api/generated/organizations/organizations.zod";
import { authKeys } from "@/lib/auth/queries";
import { noteFailure, recentFailures } from "@/lib/bug-reports/recent-failures";
import { configureEmbed, resetEmbedForTests } from "@/lib/embed/config";
import { EMBED_SESSION_PATH, embedSessionDeps } from "@/lib/embed/session";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as AuthedRoute } from "@/routes/_authed";
import { nativeFetch, pageFetch } from "./page-fetch";
import { settleReactWork } from "./settle-react-work";

/**
 * EMBEDDED, THE HOST SWITCHING PEOPLE NEVER HANDS ONE PERSON'S WORDS TO THE NEXT.
 *
 * Embedded, the person is signed in to the host app, and OpenBot trades the host's assertion for a
 * session with no page load (`renewEmbedSession`, run by the signed-in gate). A host that switches
 * people without loading the page again (Ann signs out of the host, Ben signs in) leaves OpenBot's
 * page as it was: when Ann's session is refused, the gate renews with the host's assertion, which is
 * Ben's now. OpenBot's own sign-out never ran, and what the page kept of Ann's stayed: Ben opened
 * the conversation they share and Ann's queued words were on his screen, and went with his next
 * turn, as his.
 *
 * Keeping a person's words under the person (`personalMemory`) keeps them off the next person's
 * screen; the rest of what the page kept for the last person (the failed requests a bug report
 * sends, the replies waiting to be announced, the folds they opened) went on as the next one's too.
 * So a different person answered as signed in forgets the page, as a reload would.
 *
 * Against a real HTTP server standing in for OpenBot, the real gate, the real renewal and the real
 * conversation view, composer and queue.
 */

const SHARED = "shared-conversation";
/** The conversation's own queue, as its screen names it (channel-chat.tsx). */
const KEY = `conversation:${SHARED}`;
const ANNS_WORDS = "Ann's private correction: use the Q3 numbers.";

const NativeResponse = globalThis.Response;
let openbot: ReturnType<typeof Bun.serve>;
/** Who the host app has signed in: its assertion names them. */
let hostPerson: "ann" | "ben";
/** Whose OpenBot session the browser holds, or none (it ran out, or there never was one). */
let session: "ann" | "ben" | null;

const PEOPLE = {
  ann: { id: "person-ann", email: "ann@example.com", name: "Ann Lee" },
  ben: { id: "person-ben", email: "ben@example.com", name: "Ben Ito" },
};

async function answer(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path === EMBED_SESSION_PATH) {
    const { assertion } = (await request.json()) as { assertion: string };
    session = assertion === "assertion-ben" ? "ben" : "ann";
    return NativeResponse.json({}, { status: 201 });
  }
  if (session === null)
    return NativeResponse.json(
      { status: 401, code: "UNAUTHENTICATED", detail: "Sign in to OpenBot." },
      { status: 401, headers: { "content-type": "application/problem+json" } },
    );
  if (path === "/api/v2/people/me/organizations")
    return NativeResponse.json(
      ListOrganizationsResponse.parse({
        organizations: [
          {
            id: "org_acme",
            slug: "acme",
            name: "Acme",
            role: "member",
            active: true,
            personal: false,
          },
        ],
        canCreate: false,
        nextCursor: null,
      }),
    );
  if (path === "/api/v2/organizations/org_acme/people/me")
    return NativeResponse.json({
      person: {
        ...PEOPLE[session],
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
  // The next read of who is signed in is refused, renews with the host's assertion (lib/client.ts),
  // and answers whoever that names now.
  await queryClient.refetchQueries({ queryKey: authKeys.currentUser() });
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

test("a host that switches people without a page load forgets what the page kept for the last one", async () => {
  await runGate();
  expect(signedInNow()).toBe("person-ann");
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
  expect(signedInNow()).toBe("person-ben");

  // Ben's bug report carries nothing of Ann's.
  expect(recentFailures().map((failure) => failure.path)).not.toContain(
    annsRequest,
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
