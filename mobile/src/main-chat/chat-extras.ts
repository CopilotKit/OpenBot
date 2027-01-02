/**
 * WHERE THE CHAT MENU'S OTHER ROWS GO: Files and links, Tasks, Routines, Goals, Global settings and OpenBot home
 * (the design's conversation menu, `#chatMore`). Each opens a screen the phone has, or the web app's page in the
 * browser where the phone has none: on the address people open this OpenBot at (the server's `appUrl`; my.open.bot on
 * OpenBot Cloud, where the phone talks to api.open.bot), in the organization the person works in, through the phone's
 * one way to a web page (../web-app-page.ts). None is drawn without somewhere to go.
 *
 * - Tasks: Inbox, where the phone keeps what Bots work on (In progress, Done today), as the web's Tasks list.
 * - Routines: the phone's Routines screen, every Bot's routines grouped by Bot.
 * - Goals: the web app's page of the Bot's routines and goals. The phone has no goals screen.
 * - Files and links: the web app's conversation with its Files and links panel open, where the server lists a
 *   conversation's files (`conversationFiles`). The phone has no files screen.
 * - Global settings: Account, the phone's copy of the web app's Settings.
 * - OpenBot home: Home.
 */
import { webAppOrigin, webAppPage } from "../web-app-page";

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
    appUrl,
    serverUrl,
    organizationId,
  }: {
    botId: string;
    conversationId: string;
    /** The server's `appUrl`: where people open it in a browser. */
    appUrl: string | undefined;
    /** The phone's own server, where the web app is served beside it when there is no `appUrl`. */
    serverUrl: string;
    /** The organization the person works in here. */
    organizationId: string | undefined;
  },
): ChatExtraPlace {
  const web = (path: string) => ({
    web: webAppPage(webAppOrigin(appUrl, serverUrl), path, organizationId),
  });
  switch (row) {
    case "tasks":
      return { app: "/notifications" };
    case "routines":
      return { app: "/routines" };
    case "goals":
      return web(`/bots/${encodeURIComponent(botId)}/routines`);
    case "files":
      return web(`/channel/${encodeURIComponent(conversationId)}?files=true`);
    case "global-settings":
      return { app: "/account" };
    case "home":
      return { app: "/home" };
  }
}
