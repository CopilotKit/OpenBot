import { LINK_ORGANIZATION_PARAM } from "@openbot/shared/bot-link";
import { desktopShell } from "@/lib/desktop/shell";
import { currentOrganizationId } from "@/lib/organizations/current";

/** A notification OpenBot raises, and the page of OpenBot a click on it opens. */
export type Notice = {
  title: string;
  body: string;
  /** Two tabs raising the same notice show it once. */
  tag: string;
  /** An OpenBot path: `/channel/c-1`, `/bots/expenses`. */
  path: string;
  /** In a browser, what a click does. OpenBot Desktop opens `path` itself. */
  onClick?: () => void;
};

/**
 * The tag of every notice about one conversation, whether it replied or needs the person: a browser
 * and Windows replace a notice with the next of the same tag, so one conversation's moment is one
 * notice however it was raised.
 */
export function conversationTag(channelId: string): string {
  return `openbot-${channelId}`;
}

/** Whether the person can see OpenBot now, in which case what is on screen says it all. */
export function inSight(): boolean {
  return document.visibilityState === "visible" && document.hasFocus();
}

/**
 * `path` naming the organization the page works in as it raises the notice (`?organization=`), as
 * the server names it on every web push and link: a click after the person moved to another of their
 * organizations opens it in the one it is about (routes/_authed.tsx), never a page there that can't
 * find it. A path that names one already keeps it.
 */
export function inItsOrganization(
  path: string,
  organization = currentOrganizationId(),
): string {
  if (organization === undefined) return path;
  let url: URL;
  try {
    url = new URL(path, "http://openbot.invalid");
  } catch {
    return path;
  }
  if (url.searchParams.has(LINK_ORGANIZATION_PARAM)) return path;
  url.searchParams.set(LINK_ORGANIZATION_PARAM, organization);
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Raises `notice`, if notifications may be shown (the caller asks `notificationsAllowed` first).
 *
 * IN OPENBOT DESKTOP the desktop app shows it (`notify`, desktop/src-tauri/src/notice.rs). On
 * Windows only a toast it builds can bring OpenBot back at `path` from the notification centre: an
 * app installed without a package has to be opened by a link there, which the notification plugin's
 * toasts cannot carry. A desktop app from before that command shows it through the plugin, whose
 * script stands in for `Notification`, with the page in `extra.path`.
 */
export function showNotice(raised: Notice): void {
  const notice = { ...raised, path: inItsOrganization(raised.path) };
  const shell = desktopShell();
  if (!shell) {
    browserNotice(notice);
    return;
  }
  shell
    .invoke("plugin:openbot-desktop|notify", {
      title: notice.title,
      body: notice.body,
      path: notice.path,
      tag: notice.tag,
    })
    .catch(() => browserNotice(notice));
}

function browserNotice(notice: Notice) {
  const options: NotificationOptions & { extra: { path: string } } = {
    body: notice.body,
    tag: notice.tag,
    extra: { path: notice.path },
  };
  try {
    const shown = new Notification(notice.title, options);
    if (notice.onClick) {
      const open = notice.onClick;
      shown.onclick = () => {
        window.focus();
        open();
        shown.close?.();
      };
    }
  } catch {
    // A browser that refuses the constructor still has the badge.
  }
}
