import { Redirect, Stack, useLocalSearchParams } from "expo-router";
import type { NotificationTransport } from "../src/api/generated/model";
import { authClient } from "../src/auth";
import { Notice, ScrollScreen } from "../src/components";
import {
  useHearsConnectorRequests,
  useNotificationRouting,
} from "../src/notification-routing";
import { KindChannels } from "../src/notification-rows";
import { queries } from "../src/queries";
import {
  CONNECTOR_REQUESTS,
  CONNECTOR_REQUESTS_ROW,
  kindNamed,
  requestsGo,
  sends,
} from "../src/update-routes";
import { useLoad } from "../src/use-load";
import { useRedesign } from "../src/use-redesign";

/**
 * ONE KIND OF UPDATE, in the new design (Notifications → Where updates go → a kind): what the kind is, then a switch
 * for each way this OpenBot can send it, saved as it changes, as the web app's page for a kind. An admin's connector
 * requests have one too, with the ways the server says it can tell them. Today's design keeps every switch on
 * Notifications itself, so this address goes back there, as does a kind it doesn't know.
 */
export default function NotificationKindScreen() {
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session);
  const { kind } = useLocalSearchParams<{ kind?: string }>();
  const routing = useNotificationRouting(signedIn);
  const redesign = useRedesign(signedIn);
  const hearsRequests = useHearsConnectorRequests(signedIn);
  // Whether the new design is offered is known once the deployment is read: nothing is decided before.
  const offerRead = useLoad(queries.deployment(), signedIn).data !== undefined;
  if (!session && !isPending) return <Redirect href="/" />;
  const requests = kind === CONNECTOR_REQUESTS;
  const known = kindNamed(kind);
  if (offerRead && (!redesign.on || (!requests && !known)))
    return <Redirect href="/notification-settings" />;
  const { action, saved, data, setRoute, setRequests, value } = routing;
  return (
    <ScrollScreen
      refreshing={saved.pending}
      onRefresh={() => void saved.refresh()}
    >
      <Stack.Screen
        options={{
          title: requests ? CONNECTOR_REQUESTS_ROW.title : known?.title,
        }}
      />
      <Notice message={action.error || saved.error || undefined} />
      {!data || !redesign.on ? null : requests ? (
        // Anyone but an admin has nothing here: nobody asks them.
        hearsRequests ? (
          <KindChannels
            description={CONNECTOR_REQUESTS_ROW.description}
            channels={data.requestChannels.map((channel) => ({
              id: channel.id,
              title: channel.title,
              on: value(
                `requests-${channel.id}`,
                requestsGo(data.routing.appAccessRequest ?? "all", channel.id),
              ),
            }))}
            name={(title) => `${CONNECTOR_REQUESTS_ROW.what} by ${title}`}
            disabled={Boolean(action.busy)}
            onChange={setRequests}
            none="Requests wait in Admin → Connectors. Push, email, Slack, Microsoft Teams and text messages show up here once they're set up where OpenBot runs."
            stays="Every connector request also waits in Admin → Connectors."
          />
        ) : null
      ) : known ? (
        <KindChannels
          description={known.description}
          channels={data.transports.map((transport) => ({
            id: transport.id,
            title: transport.title,
            on: value(
              `${known.kind}-${transport.id}`,
              sends(data.routing[known.kind], transport.id),
            ),
          }))}
          name={(title) => `${known.title} by ${title}`}
          disabled={Boolean(action.busy)}
          onChange={(transport, on) =>
            setRoute(known.kind, transport as NotificationTransport, on)
          }
          // As the web app says it: none is available here, and nobody is sent to an admin for it.
          none="Updates stay in OpenBot. Push, Slack, Microsoft Teams and text messages aren't available on this OpenBot yet."
          stays="Every update also stays in OpenBot."
        />
      ) : null}
    </ScrollScreen>
  );
}
