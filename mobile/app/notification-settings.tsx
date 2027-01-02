import { Redirect, router } from "expo-router";
import { ME, ORGANIZATION_ID } from "../src/api";
import type { NotificationTransportOption } from "../src/api/generated/model";
import { updatePreferences } from "../src/api/generated/people/people";
import { authClient } from "../src/auth";
import { ChiefOfStaffSection, useBriefPause } from "../src/chief-of-staff";
import {
  Notice,
  Row,
  Rows,
  ScrollScreen,
  Section,
  Text,
  Toggle,
} from "../src/components";
import {
  useHearsConnectorRequests,
  useNotificationRouting,
} from "../src/notification-routing";
import {
  NotificationsFirstRows,
  WhereUpdatesGo,
} from "../src/notification-rows";
import { briefSummary } from "../src/proactivity";
import { queries } from "../src/queries";
import {
  CONNECTOR_REQUESTS,
  CONNECTOR_REQUESTS_ROW,
  DESIGN_ORDER,
  kindNamed,
  requestsSummary,
  routeSummary,
  sends,
  UPDATE_KINDS,
  type UpdateKind,
} from "../src/update-routes";
import { useLoad } from "../src/use-load";
import { useRedesign } from "../src/use-redesign";

/**
 * Notification settings, opened from Account: whether the person's Bots check in for them at all, and which ways
 * each kind of update reaches them. The web app's Settings, Notifications, less what only a browser has. A way
 * OpenBot isn't set up to send by here isn't listed, and where only push is, each kind is one switch.
 *
 * In the new design (as the web app's): Proactivity, the Morning brief and Checks across Bots first, then Where updates
 * go, each kind saying where it goes and opening a page of its switches (app/notification-kind.tsx), an admin's
 * connector requests last.
 */
export default function NotificationSettingsScreen() {
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session);
  const routing = useNotificationRouting(signedIn);
  const redesign = useRedesign(signedIn).on;
  if (!session && !isPending) return <Redirect href="/" />;
  if (redesign) return <NewDesign routing={routing} />;
  const { action, saved, data, save, setRoute, value } = routing;
  function setCheckIns(on: boolean) {
    void save("check-ins", on, () =>
      updatePreferences(ORGANIZATION_ID, ME, { proactive: on ? "on" : "off" }),
    );
  }
  const toggle = (
    kind: UpdateKind,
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
                {UPDATE_KINDS.map((each) => (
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
            UPDATE_KINDS.map((each) => (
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

/**
 * NOTIFICATIONS in the new design (notifications-phone): Proactivity's switch, the Morning brief and Checks across Bots,
 * each where this OpenBot has it; then Where updates go. Everything today's screen sets is still here: the switches of
 * each kind are a row away, on its own page.
 */
function NewDesign({
  routing,
}: {
  routing: ReturnType<typeof useNotificationRouting>;
}) {
  const { action, saved, data, save, value } = routing;
  const brief = useLoad(queries.morningBrief());
  const checks = useLoad(queries.chiefOfStaff());
  // Its Chief of Staff paused itself: the brief's row says Paused, never its days and time.
  const briefPaused = useBriefPause() !== null;
  const hearsRequests = useHearsConnectorRequests(true);
  const open = (kind: string) =>
    router.push({ pathname: "/notification-kind", params: { kind } });
  return (
    <ScrollScreen
      refreshing={saved.pending}
      onRefresh={() => {
        void saved.refresh();
        void brief.refresh();
        void checks.refresh();
      }}
    >
      <Notice message={action.error || saved.error || undefined} />
      {data ? (
        <>
          <NotificationsFirstRows
            proactivity={{
              on: value("check-ins", data.checkIns),
              allowed: data.checkInsAllowed,
              disabled: Boolean(action.busy),
              onChange: (on) =>
                void save("check-ins", on, () =>
                  updatePreferences(ORGANIZATION_ID, ME, {
                    proactive: on ? "on" : "off",
                  }),
                ),
            }}
            // An OpenBot from before the brief or the checks answers null for them: no row.
            {...(brief.data
              ? {
                  brief: {
                    summary: briefSummary(brief.data, briefPaused),
                    onPress: () => router.push("/morning-brief"),
                  },
                }
              : {})}
            {...(checks.data
              ? { checks: { onPress: () => router.push("/chief-of-staff") } }
              : {})}
          />
          <Notice message={brief.error || checks.error} />
          <WhereUpdatesGo
            kinds={[
              ...DESIGN_ORDER.map((kind) => ({
                key: kind,
                title: kindNamed(kind)?.title ?? kind,
                summary: routeSummary(data.routing[kind], data.transports),
                onPress: () => open(kind),
              })),
              ...(hearsRequests
                ? [
                    {
                      key: CONNECTOR_REQUESTS,
                      title: CONNECTOR_REQUESTS_ROW.title,
                      summary: requestsSummary(
                        data.routing.appAccessRequest ?? "all",
                        data.requestChannels,
                      ),
                      onPress: () => open(CONNECTOR_REQUESTS),
                    },
                  ]
                : []),
            ]}
          />
        </>
      ) : null}
    </ScrollScreen>
  );
}
