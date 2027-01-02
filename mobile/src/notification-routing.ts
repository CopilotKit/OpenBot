/**
 * Notifications' reads and saves, shared by its screen (app/notification-settings.tsx) and, in the new design, the
 * screen of one kind of update (app/notification-kind.tsx): whether the person's Bots check in for them, where each kind
 * goes, the ways this OpenBot can send by, and for an admin where they hear about connector requests. One read for both
 * screens, so a switch changed on one is what the other shows.
 */
import { useState } from "react";
import { everyPage, ME, ORGANIZATION_ID } from "./api";
import { listCheckIns } from "./api/generated/check-ins/check-ins";
import type {
  AppAccessRequestRoute,
  NotificationTransport,
  UpdateNotificationSettingsRequestRouting,
} from "./api/generated/model";
import {
  getNotificationSettings,
  listNotificationTransports,
  updateNotificationSettings,
} from "./api/generated/notification-settings/notification-settings";
import { getPreferences } from "./api/generated/people/people";
import { queries } from "./queries";
import { nextRequestsRoute, nextRoute, type UpdateKind } from "./update-routes";
import { useAction } from "./use-action";
import { useLoad } from "./use-load";

/** Everything Notifications shows, read together. */
export function loadNotificationSettings() {
  return Promise.all([
    getPreferences(ORGANIZATION_ID, ME),
    listCheckIns(ORGANIZATION_ID),
    getNotificationSettings(ORGANIZATION_ID, ME),
    everyPage(
      (page) => listNotificationTransports(ORGANIZATION_ID, page),
      (page) => page.notificationTransports,
    ),
  ]).then(([preferences, checkIns, settings, transports]) => ({
    checkIns: preferences.proactive === "on",
    checkInsAllowed: checkIns.allowed,
    routing: settings.routing,
    transports,
    // The ways an admin can hear about a connector request; an OpenBot from before them says none.
    requestChannels: settings.appAccessRequestChannels ?? [],
  }));
}

/** Notifications' one read, as both its screens share it. */
export const notificationSettingsQuery = () => ({
  queryKey: ["notificationSettings"],
  queryFn: loadNotificationSettings,
});

/**
 * Notifications' settings, read and saved: the read, each switch as pressed while it saves (and what OpenBot kept
 * after), and a kind's change of one way. One kind at a time, so a change on another device to another kind stays.
 */
export function useNotificationRouting(signedIn: boolean) {
  const action = useAction();
  const saved = useLoad(notificationSettingsQuery(), signedIn);
  // A switch follows the press while it saves, and what OpenBot kept after.
  const [pressed, setPressed] = useState<Record<string, boolean>>({});
  async function save(key: string, on: boolean, work: () => Promise<unknown>) {
    setPressed((all) => ({ ...all, [key]: on }));
    await action.run(key, async () => {
      await work();
      await saved.refresh();
    });
    setPressed(({ [key]: _, ...rest }) => rest);
  }
  const data = saved.data;
  const setRoute = (
    kind: UpdateKind,
    transport: NotificationTransport,
    on: boolean,
  ) =>
    void save(`${kind}-${transport}`, on, () =>
      updateNotificationSettings(ORGANIZATION_ID, ME, {
        routing: {
          [kind]: nextRoute(data?.routing[kind] ?? "all", transport, on),
        } as UpdateNotificationSettingsRequestRouting,
      }),
    );
  const setRequests = (channel: string, on: boolean) =>
    void save(`requests-${channel}`, on, () =>
      updateNotificationSettings(ORGANIZATION_ID, ME, {
        routing: {
          appAccessRequest: nextRequestsRoute(
            (data?.routing.appAccessRequest ?? "all") as AppAccessRequestRoute,
            (data?.requestChannels ?? []).map((each) => each.id),
            channel,
            on,
          ),
        },
      }),
    );
  const value = (key: string, stored: boolean) => pressed[key] ?? stored;
  return { action, saved, data, save, setRoute, setRequests, value };
}

/**
 * Whether the person hears about connector requests: an admin of an organization, as the web app decides it. Nobody in
 * the personal edition is asked for anything, and a role that can't be read is a member's.
 */
export function useHearsConnectorRequests(signedIn: boolean): boolean {
  const me = useLoad(queries.me(), signedIn).data;
  const deployment = useLoad(queries.deployment(), signedIn).data;
  const role = me?.person.role;
  return (
    (role === "owner" || role === "admin") &&
    deployment !== undefined &&
    deployment.edition !== "personal"
  );
}
