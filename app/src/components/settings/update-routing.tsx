import { setUpByOf } from "@openbot/shared/feature-gates";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment } from "react";
import { IconInbox, IconRoute } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { buttonVariants } from "@/components/ui/button";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import type {
  AppAccessRequestChannel,
  AppAccessRequestRoute,
} from "@/lib/api/generated/model";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import {
  setAppAccessRequestRouteMutationOptions,
  setUpdateRoutingMutationOptions,
} from "@/lib/bot-lifecycle/mutations";
import {
  appAccessRequestRoutingQueryOptions,
  type UpdateKind,
  type UpdateTransport,
  updateRoutingQueryOptions,
} from "@/lib/bot-lifecycle/queries";
import { transportsQueryOptions } from "@/lib/delivery";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { mayOpenSetup } from "@/lib/setup/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * How each channel is turned on: Slack and Teams through an OpenTag pairing, Telegram through its channel, text messages through Twilio, push through
 * OpenBot Mobile. Each is a setting where OpenBot runs, read at start-up, so the docs say what to set; the two
 * sections sit together there. The setup checklist links the same page for Slack and Teams.
 */
export const CHANNEL_SETUP_DOCS =
  "https://github.com/CopilotKit/openbot/blob/main/docs/configuration.md#slack-and-microsoft-teams-opentag-pairing";

/**
 * The words this screen gives each kind of update. They stay written here, on the screen that shows
 * them, because the screen guide a Bot reads directions from looks for each label it names in this
 * file. The chat cards keep the same words in lib/bot-lifecycle/update-words.ts, so their bundle
 * doesn't take in this screen; tests/update-words-match-screen.test.ts holds the two equal.
 */
export const KIND_LABEL: Record<
  UpdateKind,
  { title: string; description: string }
> = {
  progress: {
    title: "Progress",
    description: "Replies and results from work you weren't watching.",
  },
  decision: {
    title: "Decisions",
    description: "Approvals a Bot needs before it acts.",
  },
  question: {
    title: "Questions",
    description: "Things a Bot asked you and is waiting on.",
  },
  attention: {
    title: "Something needs you",
    description: "What your Bots' proactivity found, every Bot in one message.",
  },
};

const TRANSPORTS: { id: UpdateTransport; label: string }[] = [
  { id: "push", label: "Push" },
  { id: "slack", label: "Slack" },
  { id: "teams", label: "Microsoft Teams" },
  { id: "telegram", label: "Telegram" },
  { id: "sms", label: "SMS" },
];

/**
 * Which channels each kind of update may use, for every one of the person's Bots at once. How much
 * a given Bot sends is that Bot's own Notifications setting, on its page.
 */
export function UpdateRoutingSection() {
  const routing = useQuery(updateRoutingQueryOptions());
  const transports = useQuery(transportsQueryOptions());
  const save = useMutation(setUpdateRoutingMutationOptions(queryClient));
  /*
   * Who can turn a channel on: an admin, or the one person running OpenBot themselves (the same rule as Settings,
   * Setup). They get the way to; anyone else is told they aren't available here, never sent to an admin.
   */
  const user = useQuery(currentUserQueryOptions());
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  /*
   * Only where whoever runs this OpenBot sets it up (shared/feature-gates.ts): on OpenBot Cloud
   * nobody in an organization can, so nobody is shown how or sent to an admin.
   */
  const setsUp =
    mayOpenSetup(user.data, capabilities.data) &&
    setUpByOf(capabilities.data) === "admin";
  /*
   * A channel this deployment has not set up can carry nothing, so its switch is off and disabled
   * whatever the stored preference says, rather than on beside a channel that delivers nothing. The
   * preference itself is left alone: an administrator who configures Slack later finds it as the
   * person last set it. When the deployment's channels could not be read, the preference is shown
   * as it is rather than every channel claimed unavailable.
   */
  const configured = (transport: UpdateTransport) =>
    transports.data ? transports.data[transport] : true;
  /*
   * Only the channels that can carry something get a switch. A channel that is not set up has nothing to choose, and
   * four rows of switches nobody can turn on said less than one sentence does. Its stored preference is kept as it is
   * and shows again once the channel is set up.
   */
  const shown = TRANSPORTS.filter((transport) => configured(transport.id));
  const choosing =
    !routing.isPending &&
    !transports.isPending &&
    !routing.error &&
    shown.length > 0;
  /*
   * OpenBot Desktop runs OpenBot on this computer, and every one of these channels needs OpenBot where the internet can
   * reach it (a phone, OpenTag, Twilio calling it). Its settings are the Desktop's own, so it gets no link to them.
   */
  const desktop = desktopShell() !== null;
  return (
    <PageSection
      // Said only above the switches: above the empty state it would point at nothing to choose.
      description={choosing ? "Every update also stays in OpenBot." : undefined}
      title="Where updates go"
    >
      {routing.isPending || transports.isPending ? null : routing.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            routing.error,
            "Couldn't load where your updates go. Try again in a moment.",
          )}
        </p>
      ) : shown.length === 0 ? (
        <PageEmpty
          action={
            setsUp && !desktop ? (
              // An anchor rather than Button: Base UI gives a rendered anchor role="button", and this is a link.
              <a
                className={cn(
                  buttonVariants({ size: "sm", variant: "outline" }),
                )}
                href={CHANNEL_SETUP_DOCS}
                rel="noopener noreferrer"
                target="_blank"
              >
                How to set them up
              </a>
            ) : undefined
          }
          icon={IconRoute}
          title="Updates stay in OpenBot"
        >
          {desktop
            ? "Push, Slack, Microsoft Teams, Telegram and text messages need OpenBot running on a server."
            : setsUp
              ? "Push, Slack, Microsoft Teams, Telegram and text messages show up here once they're set up where OpenBot runs."
              : "Push, Slack, Microsoft Teams, Telegram and text messages aren't available on this OpenBot yet."}
        </PageEmpty>
      ) : (
        <PageRows>
          {(Object.keys(KIND_LABEL) as UpdateKind[]).map((kind, index) => {
            // The pressed switches from the frame they are pressed in, dimmed until saved.
            const current =
              save.isPending && save.variables.kind === kind
                ? save.variables.transports
                : routing.data[kind];
            const allowed = (transport: UpdateTransport) =>
              current === "all" || current.includes(transport);
            return (
              <Fragment key={kind}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle>{KIND_LABEL[kind].title}</ItemTitle>
                    <ItemDescription>
                      {KIND_LABEL[kind].description}
                    </ItemDescription>
                  </ItemContent>
                  <ItemFooter className="flex-wrap justify-start gap-x-6 gap-y-3">
                    {shown.map((transport) => (
                      <div
                        className="flex items-center gap-2 text-sm"
                        key={transport.id}
                      >
                        <Switch
                          aria-label={`${KIND_LABEL[kind].title} by ${transport.label}`}
                          checked={
                            configured(transport.id) && allowed(transport.id)
                          }
                          disabled={save.isPending || !configured(transport.id)}
                          onCheckedChange={(checked) => {
                            const next = TRANSPORTS.map((t) => t.id).filter(
                              (id) =>
                                id === transport.id ? checked : allowed(id),
                            );
                            save.mutate({
                              kind,
                              transports:
                                next.length === TRANSPORTS.length
                                  ? "all"
                                  : next,
                              // The one way switched is what is sent, where the server takes it.
                              toggle: { transport: transport.id, on: checked },
                            });
                          }}
                          size="sm"
                        />
                        <span className="leading-tight whitespace-nowrap">
                          {transport.label}
                        </span>
                      </div>
                    ))}
                  </ItemFooter>
                </Item>
              </Fragment>
            );
          })}
        </PageRows>
      )}
      {save.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(save.error)}
        </p>
      ) : null}
    </PageSection>
  );
}

/** Every way OpenBot knows to tell an admin about a request, in the server's order. */
const APP_REQUEST_CHANNELS: readonly AppAccessRequestChannel[] = [
  "push",
  "email",
  "slack",
  "teams",
  "sms",
];

const APP_REQUESTS_ROW = {
  title: "Someone requests a connector",
  description:
    "Who asked, for which connector and Bot, and whether it's urgent.",
};

/**
 * For an admin of an organization: where they hear that someone asked for access to an app, in the
 * same row as each kind of update above. The switches are the ways the server says it can tell them
 * (`appAccessRequestChannels`), each named as the server names it, so one this browser doesn't know
 * yet still shows. Every way until they choose (`all`), which also takes in a way set up later.
 *
 * Not drawn for a member, whom nobody asks, nor in the personal edition, where nobody else can ask.
 */
export function AppRequestRoutingSection() {
  const user = useQuery(currentUserQueryOptions());
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const admin =
    isOrganizationAdmin(user.data?.role) &&
    capabilities.data !== undefined &&
    capabilities.data.edition !== "personal";
  const routing = useQuery({
    ...appAccessRequestRoutingQueryOptions(),
    enabled: admin,
  });
  const save = useMutation(
    setAppAccessRequestRouteMutationOptions(queryClient),
  );
  const desktop = desktopShell() !== null;
  if (!admin) return null;
  const channels = routing.data?.channels ?? [];
  // The pressed switch from the frame it is pressed in, dimmed until saved.
  const route = save.isPending ? save.variables.route : routing.data?.route;
  return (
    <PageSection
      description={
        channels.length > 0
          ? "Every connector request also waits in Admin → Connectors."
          : undefined
      }
      title="Requests for connectors"
    >
      {routing.isPending ? null : routing.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            routing.error,
            "Couldn't load where you hear about connector requests. Try again in a moment.",
          )}
        </p>
      ) : channels.length === 0 ? (
        <PageEmpty
          action={
            desktop ? undefined : (
              // An anchor rather than Button, as above: this is a link.
              <a
                className={cn(
                  buttonVariants({ size: "sm", variant: "outline" }),
                )}
                href={CHANNEL_SETUP_DOCS}
                rel="noopener noreferrer"
                target="_blank"
              >
                How to set them up
              </a>
            )
          }
          icon={IconInbox}
          title="Requests stay in OpenBot"
        >
          {desktop
            ? "Requests wait in Admin → Connectors. Push, email, Slack, Microsoft Teams, Telegram and text messages need OpenBot running on a server."
            : "Requests wait in Admin → Connectors. Push, email, Slack, Microsoft Teams, Telegram and text messages show up here once they're set up where OpenBot runs."}
        </PageEmpty>
      ) : (
        <PageRows>
          <Item size="sm">
            <ItemContent>
              <ItemTitle>{APP_REQUESTS_ROW.title}</ItemTitle>
              <ItemDescription>{APP_REQUESTS_ROW.description}</ItemDescription>
            </ItemContent>
            <ItemFooter className="flex-wrap justify-start gap-x-6 gap-y-3">
              {channels.map((channel) => (
                <div
                  className="flex items-center gap-2 text-sm"
                  key={channel.id}
                >
                  <Switch
                    aria-label={`${APP_REQUESTS_ROW.title} by ${channel.title}`}
                    checked={allowedBy(route ?? routing.data.route, channel.id)}
                    disabled={save.isPending}
                    onCheckedChange={(checked) => {
                      const route = nextAppRequestRoute(
                        routing.data.route,
                        channels.map((each) => each.id),
                        channel.id,
                        checked,
                      );
                      // A way this browser doesn't know can't be named in a change: it goes whole.
                      const known = (
                        APP_REQUEST_CHANNELS as readonly string[]
                      ).includes(channel.id);
                      save.mutate({
                        route,
                        toggle: known
                          ? {
                              channel: channel.id as AppAccessRequestChannel,
                              on: checked,
                            }
                          : null,
                      });
                    }}
                    size="sm"
                  />
                  <span className="leading-tight whitespace-nowrap">
                    {channel.title}
                  </span>
                </div>
              ))}
            </ItemFooter>
          </Item>
        </PageRows>
      )}
      {save.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(save.error)}
        </p>
      ) : null}
    </PageSection>
  );
}

function allowedBy(route: AppAccessRequestRoute, channel: string): boolean {
  return route === "all" || (route as readonly string[]).includes(channel);
}

/**
 * The route after one switch changes. Every way the admin could be told, known to this browser or
 * offered by the server, keeps its answer; the one switched takes the new one. Every way on is
 * `all` again, which also takes in a way set up later.
 */
export function nextAppRequestRoute(
  route: AppAccessRequestRoute,
  offered: readonly string[],
  channel: string,
  on: boolean,
): AppAccessRequestRoute {
  const every = [...new Set<string>([...APP_REQUEST_CHANNELS, ...offered])];
  const next = every.filter((id) =>
    id === channel ? on : allowedBy(route, id),
  );
  // A way the server offers that this browser doesn't know is the server's to name; it is sent back.
  return next.length === every.length
    ? "all"
    : (next as AppAccessRequestChannel[]);
}
