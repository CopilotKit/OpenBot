/**
 * WHAT A ROW OF THE CHAT MENU DOES, in one place: the more (...) menu on a chat's bar and a subthread's options sheet
 * (app/subthread-options.tsx, "All subthread options" on a row) both press their rows here, so a row does the same
 * wherever it is drawn (./chat-menu.ts draws them).
 */
import { type Href, router } from "expo-router";
import { Linking } from "react-native";
import type { Conversation } from "../api/generated/model";
import { serverUrl } from "../auth";
import type { SubthreadMenuId } from "../subthreads/menu";
import { chatExtraPlace } from "./chat-extras";
import { type ChatMenuRowId, peopleRowScreen } from "./chat-menu";
import { newSubthreadHref } from "./new-subthread";

const OWN: readonly ChatMenuRowId[] = [
  "rename",
  "pin",
  "move",
  "schedule",
  "archive",
  "leave",
  "remove",
];

/** Its Bot's main chat, as Back to {Bot} goes: taken back down the stack to it. */
export function backToBot(conversation: Conversation, leadId: string) {
  router.dismissTo({
    pathname: "/conversation",
    params: {
      channelId: conversation.originConversationId ?? "",
      agentId: leadId,
    },
  });
}

export function runChatRow(
  row: ChatMenuRowId,
  {
    conversation,
    leadId,
    runOwn,
    appUrl,
    organizationId,
    shared = false,
  }: {
    conversation: Conversation;
    /** It opens as a shared conversation for this person: People in this group is its people, not a group's details. */
    shared?: boolean;
    /** The chat's own Bot. */
    leadId: string;
    /** The subthread's own rows (src/subthreads/use-subthread-menu.ts). */
    runOwn: (row: SubthreadMenuId) => void;
    /** The server's `appUrl`, where a web page opens (../web-app-page.ts). */
    appUrl: string | undefined;
    /** The organization the person works in here, for a web page. */
    organizationId: string | undefined;
  },
) {
  if (OWN.includes(row)) runOwn(row as SubthreadMenuId);
  else if (row === "bot-settings")
    router.push({ pathname: "/bot", params: { botId: leadId } });
  else if (row === "back-to-bot") backToBot(conversation, leadId);
  else if (row === "participants")
    // Its Bots, each to mention there, and Mention a Bot or Take over (app/participants.tsx).
    router.push({
      pathname: "/participants",
      params: { channelId: conversation.id },
    });
  else if (row === "people-in-group")
    // As its heading opens them (./chat-menu.ts `peopleRowScreen`).
    router.push({
      pathname: peopleRowScreen(shared),
      params: { channelId: conversation.id },
    });
  else if (
    row === "files" ||
    row === "tasks" ||
    row === "routines" ||
    row === "goals" ||
    row === "global-settings" ||
    row === "home"
  ) {
    const there = chatExtraPlace(row, {
      botId: leadId,
      conversationId: conversation.id,
      appUrl,
      serverUrl,
      organizationId,
    });
    if ("web" in there) void Linking.openURL(there.web).catch(() => {});
    // A tab is gone to, not stacked: Inbox and Account are the tab bar's own.
    else if (row === "tasks" || row === "global-settings")
      router.navigate(there.app as Href);
    else router.push(there.app as Href);
  } else if (row === "add-people")
    // A new shared conversation with this Bot and the people picked, as ChatGPT and Teams start a group chat from a
    // one-to-one chat; this one stays as it is.
    router.push({
      pathname: "/new-conversation",
      params: { from: conversation.id },
    });
  // New subthread: a blank one with this Bot, made on its first send, as the web app's (./new-subthread.ts).
  else router.push(newSubthreadHref(leadId, conversation.id));
}
