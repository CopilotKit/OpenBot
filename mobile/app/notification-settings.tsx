import { Redirect } from "expo-router";
import { useCallback, useState } from "react";
import { everyPage, ME, ORGANIZATION_ID } from "../src/api";
import { listCheckIns } from "../src/api/generated/check-ins/check-ins";
import type {
  NotificationSettings,
  NotificationTransport,
  NotificationTransportOption,
  UpdateNotificationSettingsRequestRouting,
  UpdateRoute,
} from "../src/api/generated/model";
import {
  getNotificationSettings,
  listNotificationTransports,
  updateNotificationSettings,
} from "../src/api/generated/notification-settings/notification-settings";
import {
  getPreferences,
  updatePreferences,
} from "../src/api/generated/people/people";
import { authClient } from "../src/auth";
import { ChiefOfStaffSection } from "../src/chief-of-staff";
import {
  Notice,
  Row,
  Rows,
  ScrollScreen,
  Section,
  Text,
  Toggle,
} from "../src/components";
import { useAction } from "../src/use-action";
import { useLoad } from "../src/use-load";

/**
 * The kinds of update this screen sets. An admin sets where they hear about requests for apps
 * (`appAccessRequest`) in the web app. That route can also send email.
 */
type Kind = Exclude<keyof NotificationSettings["routing"], "appAccessRequest">;

/** Each kind of update, in the web app's words (Settings, Notifications). */
const KINDS: { kind: Kind; title: string; description: string }[] = [
  {
    kind: "decision",
    title: "Decisions",
    description: "Approvals a Bot needs before it acts.",
  },
  {
    kind: "question",
    title: "Questions",
    description: "Things a Bot asked you and is waiting on.",
  },
  {
    kind: "progress",
    title: "Progress",
    description: "Replies and results from work you weren't watching.",
  },
  {
    kind: "attention",
    title: "Something needs your input",
    description: "What your Bots' proactivity found, every Bot in one message.",
  },
];

/** Every way OpenBot reaches people, so a kind sent every way is saved as "all", as the web app saves it. */
const EVERY_TRANSPORT: NotificationTransport[] = [
  "push",
  "slack",
  "teams",
  "sms",
];

const sends = (route: UpdateRoute, transport: NotificationTransport) =>
  route === "all" || route.includes(transport);

/**
 * Notification settings, opened from Account: whether the person's Bots check in for them at all, and which ways
 * each kind of update reaches them. The web app's Settings, Notifications, less what only a browser has. A way
 * OpenBot isn't set up to send by here isn't listed, and where only push is, each kind is one switch.
 */
export default function NotificationSettingsScreen() {
  const { data: session, isPending } = authClient.useSession();
  const action = useAction();
  const load = useCallback(
    () =>
      Promise.all([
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
      })),
    [],
  );
  const saved = useLoad(
    { queryKey: ["notificationSettings"], queryFn: load },
    Boolean(session),
  );
  // A switch follows the press while it saves, and what OpenBot kept after.
  const [pressed, setPressed] = useState<Record<string, boolean>>({});
  if (!session && !isPending) return <Redirect href="/" />;
  const data = saved.data;
  async function save(key: string, on: boolean, work: () => Promise<unknown>) {
    setPressed((all) => ({ ...all, [key]: on }));
    await action.run(key, async () => {
      await work();
      await saved.refresh();
    });
    setPressed(({ [key]: _, ...rest }) => rest);
  }
  function setCheckIns(on: boolean) {
    void save("check-ins", on, () =>
      updatePreferences(ORGANIZATION_ID, ME, { proactive: on ? "on" : "off" }),
    );
  }
  function setRoute(kind: Kind, transport: NotificationTransport, on: boolean) {
    const route = data?.routing[kind] ?? "all";
    const next = EVERY_TRANSPORT.filter((each) =>
      each === transport ? on : sends(route, each),
    );
    void save(`${kind}-${transport}`, on, () =>
      // One kind at a time, so a change on another device to another kind stays.
      updateNotificationSettings(ORGANIZATION_ID, ME, {
        routing: {
          [kind]: next.length === EVERY_TRANSPORT.length ? "all" : next,
        } as UpdateNotificationSettingsRequestRouting,
      }),
    );
  }
  const value = (key: string, stored: boolean) => pressed[key] ?? stored;
  const toggle = (
    kind: Kind,
    transport: NotificationTransportOption,
    label: string,
  ) => {
    const key = `${kind}-${transport.id}`;
    return (
      <Toggle
        label={label}
        value={value(
          key,
          data ? sends(data.routing[kind], transport.id) : false,
        )}
        disabled={Boolean(action.busy)}
        onValueChange={(on) => setRoute(kind, transport.id, on)}
      />
    );
  };
  const only = data?.transports.length === 1 ? data.transports[0] : undefined;
  return (
    <ScrollScreen
      refreshing={saved.pending}
      onRefresh={() => void saved.refresh()}
    >
      <Notice message={action.error || saved.error || undefined} />
      {data ? (
        <>
          <Rows iconless>
            <Row
              title="Proactivity from all your Bots"
              description={
                !data.checkInsAllowed
                  ? "Turned off by your admin."
                  : "Your Bots tell you when something needs your input."
              }
              trailing={
                <Toggle
                  label="Proactivity from all your Bots"
                  value={
                    data.checkInsAllowed && value("check-ins", data.checkIns)
                  }
                  disabled={!data.checkInsAllowed || Boolean(action.busy)}
                  onValueChange={setCheckIns}
                />
              }
            />
          </Rows>
          <ChiefOfStaffSection />
          {data.transports.length === 0 ? (
            <Text tone="muted" className="px-1 text-sm">
              {/* As the web app says it: none is available here, and nobody is sent to an admin for it. */}
              Updates stay in OpenBot. Push, Slack, Microsoft Teams and text
              messages aren't available on this OpenBot yet.
            </Text>
          ) : only ? (
            <Section title={`${only.title} notifications`}>
              <Rows iconless>
                {KINDS.map((each) => (
                  <Row
                    key={each.kind}
                    title={each.title}
                    description={each.description}
                    trailing={toggle(each.kind, only, each.title)}
                  />
                ))}
              </Rows>
            </Section>
          ) : (
            KINDS.map((each) => (
              <Section key={each.kind} title={each.title}>
                <Rows iconless>
                  {data.transports.map((transport) => (
                    <Row
                      key={transport.id}
                      title={transport.title}
                      trailing={toggle(
                        each.kind,
                        transport,
                        `${each.title} by ${transport.title}`,
                      )}
                    />
                  ))}
                </Rows>
              </Section>
            ))
          )}
        </>
      ) : null}
    </ScrollScreen>
  );
}
