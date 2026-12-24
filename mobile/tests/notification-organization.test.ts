/**
 * A notification opens what it is about in the organization it is from (Travis, 14 Dec 2026: a morning brief from his
 * second organization opened "Couldn't find that conversation." in the one the app was working in).
 *
 * Every kind of notification OpenBot sends a phone, as it sends it, is read by the app's own routing
 * (`notificationDestination`, `notificationOrganization`) and opened through `organizationToOpenIn`, against an
 * OpenBot that answers a conversation the way the real one does: in the organization that holds it, and 404 in every
 * other. The organizations come from the app's own organization choice (../src/organization.ts), as a phone signed in
 * to two of them holds them.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  notificationDestination,
  notificationOrganization,
} from "../src/links";
import {
  createOrganizationChoice,
  type ListedOrganization,
} from "../src/organization";
import {
  organizationToOpenIn,
  type WhereDeps,
  whereConversationIs,
} from "../src/where-it-lives";

const WORK = "019ed791-bccb-7383-8fc4-51922f36737e";
const OWN = "01a205f3-78a5-7f8e-afbe-4f7b6b9d25fe";
const LEFT = "01a26790-ef5f-7006-be49-6e562b5a6f05";

/** The conversations each organization holds, as the server answers them: anywhere else is a 404. */
const HELD: Record<string, string[]> = {
  [WORK]: ["channel_99c83fef-3935-4e2b-aab1-c432080a57f5"],
  [OWN]: ["channel_a11af99e-9b89-4651-8f12-14def25998c7"],
};

/** A person in WORK and OWN, working in `current`. */
function phone(current: string, options: { offline?: boolean } = {}) {
  const organizations: ListedOrganization[] = [
    { id: WORK, name: "CopilotKit" },
    { id: OWN, name: "Travis's organization", personal: true },
  ];
  const choice = createOrganizationChoice(
    async () => organizations,
    {
      read: async () => current,
      write: async () => {},
      forget: async () => {},
    },
    () => "person",
  );
  const asked: string[] = [];
  const deps: WhereDeps = {
    choices: () => choice.choices("token"),
    async holds(organizationId, channelId) {
      asked.push(organizationId);
      if (options.offline) throw new Error("Network request failed");
      return HELD[organizationId]?.includes(channelId) ?? false;
    },
  };
  return { deps, asked };
}

/** What a tap carries into the app, read by the app's own routing. */
function tapped(data: Record<string, string>) {
  const destination = notificationDestination(data);
  if (!destination) throw new Error(`Opens nothing: ${JSON.stringify(data)}`);
  return { destination, organizationId: notificationOrganization(data) };
}

const IN_OWN = "channel_a11af99e-9b89-4651-8f12-14def25998c7";

/** Every kind of phone notification the server sends, each from OWN, with what it opens. */
const KINDS: { kind: string; data: Record<string, string>; opens: string }[] = [
  {
    kind: "a reply (and the morning brief, which is one)",
    data: {
      channelId: IN_OWN,
      kind: "reply",
      url: `openbotmobile://conversation?channelId=${IN_OWN}`,
    },
    opens: "/conversation",
  },
  {
    // "Ana mentioned you in Launch plan": the person @-mentioned in a shared conversation, sent as a reply's notice is,
    // so every OpenBot Mobile, from before shared conversations too, opens that conversation.
    kind: "a mention in a shared conversation",
    data: {
      channelId: IN_OWN,
      kind: "reply",
      url: `openbotmobile://conversation?channelId=${IN_OWN}`,
    },
    opens: "/conversation",
  },
  {
    kind: "an approval",
    data: {
      channelId: IN_OWN,
      kind: "approval",
      requestId: "ap_1",
      url: `openbotmobile://approvals?channelId=${IN_OWN}&requestId=ap_1`,
    },
    opens: "/approvals",
  },
  {
    kind: "a question a task waits on, which opens the task's conversation",
    data: {
      channelId: IN_OWN,
      kind: "question",
      requestId: "q_1",
      url: `openbotmobile://approvals?channelId=${IN_OWN}&requestId=q_1`,
      link: `openbotmobile://conversation?channelId=${IN_OWN}&requestId=q_1`,
    },
    opens: "/conversation",
  },
  {
    kind: "a question asked as a card in the conversation",
    data: {
      channelId: IN_OWN,
      kind: "question",
      url: `openbotmobile://conversation?channelId=${IN_OWN}`,
    },
    opens: "/conversation",
  },
  {
    kind: "a ping about several things",
    data: { kind: "attention", url: "openbotmobile://needs-you" },
    opens: "/needs-you",
  },
  {
    kind: "a ping about one thing",
    data: {
      kind: "attention",
      url: "openbotmobile://needs-you",
      itemId: "ci_1",
      link: "openbotmobile://check-in-item?itemId=ci_1",
    },
    opens: "/check-in-item",
  },
];

describe("every notification opens in the organization it is from", () => {
  for (const { kind, data, opens } of KINDS) {
    test(`${kind}: from another of the person's organizations, the app switches to it first`, async () => {
      const { deps } = phone(WORK);
      const notification = tapped({ ...data, organizationId: OWN });
      expect(notification.destination.pathname).toBe(opens);
      expect(await organizationToOpenIn(notification, deps)).toBe(OWN);
    });

    test(`${kind}: from the organization the person works in, nothing moves`, async () => {
      const { deps, asked } = phone(OWN);
      const notification = tapped({ ...data, organizationId: OWN });
      expect(await organizationToOpenIn(notification, deps)).toBeNull();
      // Named by the server, the organization is never looked for.
      expect(asked).toEqual([]);
    });
  }

  test("every notification about a conversation opens that conversation, by its id", () => {
    for (const { kind, data } of KINDS) {
      if (!data.channelId) continue;
      expect({ kind, params: tapped(data).destination.params }).toMatchObject({
        kind,
        params: { channelId: data.channelId },
      });
    }
  });

  test("one from an organization the person has left switches nowhere: what it opens says it isn't there", async () => {
    const { deps } = phone(WORK);
    const notification = tapped({ ...KINDS[0].data, organizationId: LEFT });
    expect(await organizationToOpenIn(notification, deps)).toBeNull();
  });

  test("an admin's notice about a request for an app opens nothing on the phone, wherever it is from", () => {
    expect(
      notificationDestination({
        kind: "app_access_request",
        requestId: "r_1",
        url: "https://my.open.bot/admin/plugins?request=r_1",
        organizationId: OWN,
      }),
    ).toBeNull();
  });
});

describe("a notification from an OpenBot that doesn't say its organization", () => {
  // Exactly what Travis's phone was sent at 16:23Z, and the organization it was working in.
  const travis = {
    channelId: IN_OWN,
    kind: "reply",
    url: `openbotmobile://conversation?channelId=${IN_OWN}`,
  };

  test("Travis's morning brief opens in the organization that holds its conversation", async () => {
    const { deps, asked } = phone(WORK);
    expect(await organizationToOpenIn(tapped(travis), deps)).toBe(OWN);
    // The one the person works in first, then their others.
    expect(asked).toEqual([WORK, OWN]);
  });

  test("one about a conversation where the person already works stays there", async () => {
    const { deps } = phone(OWN);
    expect(await organizationToOpenIn(tapped(travis), deps)).toBeNull();
  });

  test("one about a conversation that was deleted is gone everywhere", async () => {
    const { deps } = phone(WORK);
    expect(await whereConversationIs("channel_deleted", deps)).toEqual({
      kind: "gone",
    });
  });

  test("offline, nothing is concluded: the tap opens where the person is", async () => {
    const { deps } = phone(WORK, { offline: true });
    await expect(organizationToOpenIn(tapped(travis), deps)).rejects.toThrow();
    await expect(whereConversationIs(IN_OWN, deps)).rejects.toThrow();
  });

  test("a ping, which is about no one conversation, is opened where the person is", async () => {
    const { deps, asked } = phone(WORK);
    expect(
      await organizationToOpenIn(
        tapped({ kind: "attention", url: "openbotmobile://needs-you" }),
        deps,
      ),
    ).toBeNull();
    expect(asked).toEqual([]);
  });
});

describe("the app is wired to it", () => {
  const source = (...parts: string[]) =>
    readFileSync(join(import.meta.dir, "..", ...parts), "utf8");

  test("a tap is opened in its organization, switched to first", () => {
    const layout = source("app", "_layout.tsx");
    expect(layout).toContain("notificationOrganization(data)");
    expect(layout).toContain("organizationToOpenIn(notification, whereDeps)");
    expect(layout).toContain("await chooseOrganization(move)");
  });

  test("a conversation not found is looked for elsewhere, and one deleted says so with a way back, not the message box", () => {
    const conversation = source("app", "conversation.tsx");
    expect(conversation).toContain("useLostConversation(");
    const gone = conversation.slice(
      conversation.indexOf('if (lost === "gone")'),
      conversation.indexOf("sendAsPerson.current ="),
    );
    expect(gone).toContain("<ConversationGone");
    expect(gone).toContain(
      "router.canGoBack() ? router.back() : router.replace",
    );
    expect(gone).not.toContain("<Composer");
  });

  test("the conversation is asked of each organization by naming it, never by moving there to look", () => {
    const deps = source("src", "open-in-organization.ts");
    expect(deps).toContain("getConversation(organizationId, channelId)");
    expect(deps).toContain("error.status === 404");
  });
});
