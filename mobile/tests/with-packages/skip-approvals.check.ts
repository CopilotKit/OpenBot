/**
 * Skip approvals on the phone, driven for real: the generated client, the phone's one query cache and the socket's
 * `dataChanged`, against a stand-in OpenBot that holds the choice. The phone must never say a conversation asks while
 * a Bot there acts without asking, and must offer nothing on an OpenBot without it.
 *
 *   cd mobile && bun test ./tests/with-packages/skip-approvals.check.ts
 */
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import { QueryObserver } from "@tanstack/react-query";
import appConfig from "../../app.config";

const PATH = "/api/v2/organizations/org_work/people/me/approval-modes/t-launch";

/** What the server holds: undefined for one from before Skip approvals. */
let held: { on: boolean; setBy: string | null; available: boolean } | undefined;
let refuse = false;
/** False for a server from before a conversation's approval mode was an address at all. */
let served = true;
const sent: unknown[] = [];

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/v2/people/me/organizations")
      return Response.json({
        organizations: [
          {
            id: "org_work",
            slug: "work",
            name: "Work",
            role: "member",
            active: true,
          },
        ],
        canCreate: false,
        nextCursor: null,
      });
    if (pathname !== PATH || !served)
      return Response.json({ detail: "Not found." }, { status: 404 });
    if (request.method === "PATCH") {
      if (!request.headers.get("Idempotency-Key"))
        return Response.json({ detail: "No key." }, { status: 400 });
      const body = (await request.json()) as { skipApprovals: boolean };
      sent.push(body);
      if (refuse)
        return Response.json(
          { detail: "Try that again in a moment." },
          { status: 503 },
        );
      held = {
        on: body.skipApprovals,
        setBy: body.skipApprovals ? "conversation" : null,
        available: true,
      };
    }
    return Response.json({
      asksEveryStep: false,
      ...(held ? { skipApprovals: { ...held, unavailableReason: null } } : {}),
    });
  },
});

mock.module("../../src/auth", () => ({
  serverUrl: `http://127.0.0.1:${server.port}`,
  authClient: {
    getAccessToken: async () => "oba_signed-in",
    refreshAfterRefusal: async () => null,
  },
  renewHostedSignIn: async () => {},
  organizationStore: {
    read: async () => null,
    write: async () => {},
    forget: async () => {},
  },
}));
mock.module("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
mock.module("expo-constants", () => ({ default: { expoConfig: appConfig } }));

const { setSignedInPerson } = await import("../../src/api");
const { KINDS, queries } = await import("../../src/queries");
const { queryClient, readAgain } = await import("../../src/query-client");
const { saveConversationSkip } = await import("../../src/skip-approvals");

async function until(ready: () => boolean) {
  for (let tries = 0; tries < 400 && !ready(); tries++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  if (!ready()) throw new Error("never ready");
}

/** The conversation screen's read, with the screen open on it. */
async function screen() {
  const observer = new QueryObserver(queryClient, {
    ...queries.conversationSkip("t-launch"),
    retry: false,
  });
  const close = observer.subscribe(() => {});
  await until(() => !observer.getCurrentResult().isPending);
  return { shown: () => observer.getCurrentResult().data, close };
}

beforeEach(() => {
  queryClient.clear();
  setSignedInPerson("ada");
  held = { on: false, setBy: null, available: true };
  refuse = false;
  served = true;
  sent.length = 0;
});
afterAll(() => {
  server.stop(true);
});

test("turned on and off, the screen says what the server answered", async () => {
  const { shown, close } = await screen();
  expect(shown()).toMatchObject({ on: false, available: true });
  await saveConversationSkip(queryClient, "t-launch", true);
  expect(shown()).toMatchObject({ on: true, setBy: "conversation" });
  await saveConversationSkip(queryClient, "t-launch", false);
  expect(shown()).toMatchObject({ on: false });
  expect(sent).toEqual([{ skipApprovals: true }, { skipApprovals: false }]);
  close();
});

test("a turn off the server refused leaves the screen saying it is on", async () => {
  held = { on: true, setBy: "bot", available: true };
  const { shown, close } = await screen();
  refuse = true;
  await expect(
    saveConversationSkip(queryClient, "t-launch", false),
  ).rejects.toThrow("Try that again in a moment.");
  expect(shown()).toMatchObject({ on: true, setBy: "bot" });
  close();
});

test("turned on in the web app, or off by an admin, the screen says so when the socket does", async () => {
  const { shown, close } = await screen();
  held = { on: true, setBy: "conversation", available: true };
  readAgain(KINDS.approvals);
  await until(() => shown()?.on === true);
  held = { on: false, setBy: null, available: false };
  readAgain(KINDS.approvals);
  await until(() => shown()?.available === false);
  expect(shown()?.on).toBe(false);
  close();
});

test("an OpenBot without it, old or older still, offers nothing", async () => {
  held = undefined;
  const without = await screen();
  expect(without.shown()).toBeNull();
  without.close();
  queryClient.clear();
  served = false;
  const older = await screen();
  expect(older.shown()).toBeNull();
  older.close();
});
