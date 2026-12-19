/**
 * Where a tap on a notification goes, read from the link the server put in it. Only known screens, and only an
 * `openbotmobile:` link with nothing in it that could point anywhere else.
 *
 * A notification carries its link in `url`, which every version of this app reads. A Proactivity notification can
 * carry a closer one in `link` as well: the one item it is about (`check-in-item`), or the Bot whose Proactivity paused
 * (`bot-proactivity`). This app opens `link` when it reads it, and `url` otherwise, so an app from before those screens
 * still opens its Needs you list from the same notification.
 *
 * Proactivity 2 adds two. A Now push about one thing on the Tasks list can name it there (`tasks?itemId=`), and the
 * morning brief opens the Chief of Staff's conversation by name (`chief-of-staff`), for a server that doesn't say
 * which conversation that is. A Now item that is a check-in item keeps naming the item itself (`check-in-item`), so
 * an app from before the Tasks tab opens it too; `needs-you` opens Tasks.
 */
export type NotificationDestination =
  | {
      pathname: "/conversation" | "/approvals";
      params: { channelId: string; requestId?: string };
    }
  | { pathname: "/needs-you"; params: Record<string, never> }
  | { pathname: "/approvals"; params: { itemId?: string } }
  | { pathname: "/chief-of-staff-chat"; params: Record<string, never> }
  | { pathname: "/check-in-item"; params: { itemId: string } }
  | { pathname: "/bot-proactivity"; params: { botId: string } };

/** The longest id a link may carry: every id OpenBot makes is far shorter. */
const ID_MAX = 200;

/** One id from the link's query, alone: present, not too long, and the only thing asked. */
function onlyId(url: URL, name: string): string | null {
  const keys = [...url.searchParams.keys()];
  if (keys.length !== 1 || keys[0] !== name) return null;
  const id = url.searchParams.get(name);
  return id && id.length <= ID_MAX ? id : null;
}

/** One link read, or null for one that isn't an address of this app's. */
function destinationOf(link: unknown): NotificationDestination | null {
  if (typeof link !== "string") return null;
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (
    url.protocol !== "openbotmobile:" ||
    url.username ||
    url.password ||
    url.hash ||
    url.port ||
    (url.pathname && url.pathname !== "/")
  )
    return null;
  if (url.hostname === "needs-you")
    return url.search ? null : { pathname: "/needs-you", params: {} };
  if (url.hostname === "chief-of-staff")
    return url.search ? null : { pathname: "/chief-of-staff-chat", params: {} };
  if (url.hostname === "tasks") {
    if (!url.search) return { pathname: "/approvals", params: {} };
    const itemId = onlyId(url, "itemId");
    return itemId ? { pathname: "/approvals", params: { itemId } } : null;
  }
  if (url.hostname === "check-in-item") {
    const itemId = onlyId(url, "itemId");
    return itemId ? { pathname: "/check-in-item", params: { itemId } } : null;
  }
  if (url.hostname === "bot-proactivity") {
    const botId = onlyId(url, "botId");
    return botId ? { pathname: "/bot-proactivity", params: { botId } } : null;
  }
  if (url.hostname !== "conversation" && url.hostname !== "approvals")
    return null;
  const channelId = url.searchParams.get("channelId");
  const requestId = url.searchParams.get("requestId");
  if (
    !channelId ||
    channelId.length > ID_MAX ||
    (requestId?.length ?? 0) > ID_MAX
  )
    return null;
  return {
    pathname: url.hostname === "conversation" ? "/conversation" : "/approvals",
    params: { channelId, ...(requestId ? { requestId } : {}) },
  };
}

/** Where a notification's data opens: its `link` when this app reads it, else its `url`, else nowhere. */
export function notificationDestination(
  value: unknown,
): NotificationDestination | null {
  if (!value || typeof value !== "object") return null;
  const data = value as Record<string, unknown>;
  return destinationOf(data.link) ?? destinationOf(data.url);
}

/**
 * The organization a notification is from, when the server said (`organizationId`, beside `url` and `link`): a phone
 * registered in several organizations hears from each, and what a notification opens is in its own one. An OpenBot
 * from before says nothing, and the app finds the conversation itself (./where-it-lives.ts).
 */
export function notificationOrganization(value: unknown): string | null {
  if (!value || typeof value !== "object") return null;
  const id = (value as Record<string, unknown>).organizationId;
  return typeof id === "string" && id.length > 0 && id.length <= ID_MAX
    ? id
    : null;
}
