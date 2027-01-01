/**
 * WHERE THE CHAT MENU'S OTHER ROWS GO: Files and links, Tasks, Routines, Goals, Global settings and OpenBot home
 * (the design's conversation menu, `#chatMore`). Each opens a screen the phone has, or the web app's page on the
 * OpenBot the phone is signed in to, in the browser, where the phone has none. None is drawn without somewhere to go.
 *
 * - Tasks: Inbox, where the phone keeps what Bots work on (In progress, Done today), as the web's Tasks list.
 * - Routines: the phone's Routines screen, every Bot's routines grouped by Bot.
 * - Goals: the web app's page of the Bot's routines and goals. The phone has no goals screen.
 * - Files and links: the web app's conversation with its Files and links panel open, where the server lists a
 *   conversation's files (`conversationFiles`). The phone has no files screen.
 * - Global settings: Account, the phone's copy of the web app's Settings.
 * - OpenBot home: Home.
 */
import { webPage } from "../account-access/model";

export type ChatExtraId =
  | "files"
  | "tasks"
  | "routines"
  | "goals"
  | "global-settings"
  | "home";

export type ChatExtraPlace =
  /** A screen of the phone's own. */
  | { app: string }
  /** The web app's page, in the browser. */
  | { web: string };

export function chatExtraPlace(
  row: ChatExtraId,
  {
    botId,
    conversationId,
    serverUrl,
  }: { botId: string; conversationId: string; serverUrl: string },
): ChatExtraPlace {
  switch (row) {
    case "tasks":
      return { app: "/notifications" };
    case "routines":
      return { app: "/routines" };
    case "goals":
      return {
        web: webPage(serverUrl, `/bots/${encodeURIComponent(botId)}/routines`),
      };
    case "files":
      return {
        web: webPage(
          serverUrl,
          `/channel/${encodeURIComponent(conversationId)}?files=true`,
        ),
      };
    case "global-settings":
      return { app: "/account" };
    case "home":
      return { app: "/home" };
  }
}
