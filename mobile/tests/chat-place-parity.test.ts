/**
 * Where a conversation sits (a Bot's main chat, one of its subthreads, or neither) is read on the phone as the web
 * app reads it (../src/main-chat/place.ts against app/src/components/main-chat/use-main-chat-view.tsx), from the same
 * fields of the same conversations: the phone reads getConversation's `botIds`, the web app its channel's `agentIds`,
 * which is the same list.
 */
import { expect, test } from "bun:test";
import { chatPlaceOf as webChatPlaceOf } from "../../app/src/components/main-chat/use-main-chat-view";
import type { AgentChannel } from "../../app/src/lib/channels/queries";
import { chatPlaceOf, type PlacedConversation } from "../src/main-chat/place";

/** Conversations as the server lists them. */
const CONVERSATIONS: [string, PlacedConversation][] = [
  ["a Bot's main chat", { botIds: ["research"], main: true }],
  [
    "a subthread its Bot drives",
    {
      botIds: ["research"],
      main: false,
      originConversationId: "c_main",
      driver: "bot",
      run: 2,
    },
  ],
  [
    "a subthread with another Bot in it",
    {
      botIds: ["research", "sales"],
      main: false,
      originConversationId: "c_main",
      driver: "person",
      tookOver: true,
      run: 3,
    },
  ],
  [
    "a subthread with two other Bots",
    {
      botIds: ["research", "sales", "finance"],
      originConversationId: "c_main",
    },
  ],
  ["a group of Bots", { botIds: ["research", "sales"], main: false }],
  ["a conversation from before main chats", { botIds: ["research"] }],
  ["a conversation with no Bot left in it", { botIds: [] }],
  [
    "a main chat a server also marks with an origin",
    { botIds: ["research"], main: true, originConversationId: "c_other" },
  ],
];

const channelOf = (conversation: PlacedConversation) =>
  ({
    id: "c_here",
    agentIds: conversation.botIds,
    main: conversation.main,
    originConversationId: conversation.originConversationId,
  }) as unknown as AgentChannel;

test("where a conversation sits is read the same", () => {
  for (const [, conversation] of CONVERSATIONS)
    expect(chatPlaceOf(conversation)).toEqual(
      webChatPlaceOf(channelOf(conversation)),
    );
  expect(
    chatPlaceOf({ botIds: ["research", "sales"], originConversationId: "c" }),
  ).toEqual({
    kind: "subthread",
    lead: "research",
    partners: ["sales"],
  });
});
