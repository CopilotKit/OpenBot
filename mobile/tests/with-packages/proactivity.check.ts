/**
 * What a Bot's screen on the phone shows of its Proactivity: what it has learned is worth raising for the person, and
 * whether it paused because nothing it raised got an answer. Read through the generated client and the mutator against
 * a stand-in deployment, as one that has them and as one from before them (which answers 404), so a phone on an older
 * OpenBot shows nothing learned and no pause rather than an error.
 */
import { afterAll, beforeEach, describe, expect, mock, test } from "bun:test";
import appConfig from "../../app.config";

/** Whether the stand-in knows the note and the pause, or is an OpenBot from before them. */
let knows = true;
let note = "";
let paused = false;
const seen: string[] = [];

const problem = (status: number, code: string) =>
  Response.json(
    { detail: "Refused.", code, status },
    { status, headers: { "content-type": "application/problem+json" } },
  );

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/api/v2/people/me/organizations")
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
    const inOrg = /^\/api\/v2\/organizations\/org_work(\/.*)$/.exec(
      url.pathname,
    );
    if (!inOrg) return problem(404, "NOT_FOUND");
    const path = inOrg[1] as string;
    seen.push(`${request.method} ${path}`);
    if (!knows) return problem(404, "NOT_FOUND");
    if (path === "/bots/ada/check-in-note")
      return Response.json({
        checkInNote: {
          botId: "ada",
          content: note,
          updatedAt: note ? "2026-12-07T10:00:00Z" : null,
          writtenAt: null,
        },
      });
    if (path === "/bots/ada/check-in-pause")
      return Response.json({
        pause: paused
          ? {
              botId: "ada",
              pausedAt: "2026-12-06T10:00:00Z",
              why: "Nothing this Bot raised got an answer in 14 days, so it stopped checking.",
            }
          : null,
      });
    return problem(404, "NOT_FOUND");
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
const { queries } = await import("../../src/queries");

beforeEach(() => {
  seen.length = 0;
  knows = true;
  note = "";
  paused = false;
  setSignedInPerson("ada");
});
afterAll(() => {
  server.stop(true);
});

describe("a Bot's Proactivity on its screen", () => {
  test("what it has learned and why it paused are read for that Bot", async () => {
    note = '- Not worth raising: "Lunch menu changed" (too_small)';
    paused = true;
    expect(await queries.proactivityNote("ada").queryFn()).toBe(note);
    expect((await queries.proactivityPause("ada").queryFn())?.why).toBe(
      "Nothing this Bot raised got an answer in 14 days, so it stopped checking.",
    );
    expect(seen).toEqual([
      "GET /bots/ada/check-in-note",
      "GET /bots/ada/check-in-pause",
    ]);
  });

  test("nothing learned and not paused is empty and null", async () => {
    expect(await queries.proactivityNote("ada").queryFn()).toBe("");
    expect(await queries.proactivityPause("ada").queryFn()).toBeNull();
  });

  test("an OpenBot from before them shows nothing learned and no pause, not an error", async () => {
    knows = false;
    expect(await queries.proactivityNote("ada").queryFn()).toBe("");
    expect(await queries.proactivityPause("ada").queryFn()).toBeNull();
  });
});
