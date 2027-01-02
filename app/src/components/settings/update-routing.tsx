import { setUpByOf } from "@openbot/shared/feature-gates";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useId } from "react";
import { IconInbox, IconRoute } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { SettingsLinkRow } from "@/components/settings/settings-link-row";
import { buttonVariants } from "@/components/ui/button";
import {
  Item,
  ItemActions,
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
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { mayOpenSetup } from "@/lib/setup/queries";
import { cn } from "@/lib/utils";
import {
  NotReadYet,
  type SettingRead,
  valueUnknown,
} from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

const ROUTING_UNREAD =
  "Couldn't load where your updates go. Try again in a moment.";
const REQUESTS_UNREAD =
  "Couldn't load where you hear about connector requests. Try again in a moment.";

/**
 * Where updates go, not read yet: its own read, or the channels this OpenBot can carry, which decide
 * which switches there are. Loading, or the section's line when either can't be read.
 */
function RoutingNotRead({
  routing,
  transports,
  rows,
}: {
  routing: SettingRead & { isPending: boolean };
  transports: SettingRead;
  rows: number;
}) {
  return routing.isPending ? (
    <NotReadYet
      className="mt-4"
      loading="Loading where your updates go"
      read={routing}
      rows={rows}
      said={ROUTING_UNREAD}
    />
  ) : (
    <NotReadYet
      className="mt-4"
      loading="Loading where your updates go"
      read={transports}
      rows={rows}
      said={ROUTING_UNREAD}
    />
  );
}

/**
 * How each channel is turned on: Slack and Teams through an OpenTag pairing, text messages through Twilio, push through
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
  { id: "sms", label: "SMS" },
];

/** Every kind of update, in the order the screen lists them. */
export const UPDATE_KINDS = Object.keys(KIND_LABEL) as UpdateKind[];

/**
 * Where each kind of update may go, read and changed: the channels this OpenBot can carry, each
 * kind's switches as pressed (the one being saved shown as it will be), and the change of one.
 */
function useUpdateRouting() {
  const routing = useQuery(updateRoutingQueryOptions());
  const transports = useQuery(transportsQueryOptions());
  const save = useMutation(setUpdateRoutingMutationOptions(queryClient));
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
  const allowed = (kind: UpdateKind, transport: UpdateTransport) => {
    // The pressed switches from the frame they are pressed in, dimmed until saved.
    const current =
      save.isPending && save.variables.kind === kind
        ? save.variables.transports
        : routing.data?.[kind];
    return (
      current !== undefined &&
      (current === "all" || current.includes(transport))
    );
  };
  const toggle = (
    kind: UpdateKind,
    transport: UpdateTransport,
    checked: boolean,
  ) => {
    const next = TRANSPORTS.map((t) => t.id).filter((id) =>
      id === transport ? checked : allowed(kind, id),
    );
    save.mutate({
      kind,
      transports: next.length === TRANSPORTS.length ? "all" : next,
      // The one way switched is what is sent, where the server takes it.
      toggle: { transport, on: checked },
    });
  };
  /** "Push · Slack", or "OpenBot only": where a kind goes, as its row in the new design says it. */
  const summary = (kind: UpdateKind) =>
    shown
      .filter((transport) => allowed(kind, transport.id))
      .map((transport) => transport.label)
      .join(" · ") || "OpenBot only";
  return {
    routing,
    transports,
    save,
    configured,
    shown,
    allowed,
    toggle,
    summary,
  };
}

/**
 * Where one kind of update goes, as its row on Notifications says it ("Push · Slack", or "OpenBot
 * only"), for a row elsewhere that opens that kind's page: undefined until it is read, and the
 * failure when it couldn't be.
 */
export function useUpdateKindSummary(kind: UpdateKind) {
  const { routing, transports, summary } = useUpdateRouting();
  return {
    summary: routing.data && !transports.isPending ? summary(kind) : undefined,
    error: routing.error,
  };
}

/**
 * Which channels each kind of update may use, for every one of the person's Bots at once. How much
 * a given Bot sends is that Bot's own Notifications setting, on its page.
 *
 * In the new design each kind is a row saying where it goes, opening a page of its own with the
 * switches ({@link UpdateKindChannels}); an admin's connector requests are the last row.
 */
export function UpdateRoutingSection() {
  const drawn = useRedesignDrawn();
  const {
    routing,
    transports,
    save,
    configured,
    shown,
    allowed,
    toggle,
    summary,
  } = useUpdateRouting();
  if (drawn)
    return (
      <PageSection title="Where updates go">
        {routing.isPending || transports.isPending ? (
          <RoutingNotRead
            routing={routing}
            rows={UPDATE_KINDS.length}
            transports={transports}
          />
        ) : routing.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {loadFailure(routing.error, ROUTING_UNREAD)}
          </p>
        ) : (
          <PageRows>
            {UPDATE_KINDS.map((kind, index) => (
              <Fragment key={kind}>
                {index > 0 ? <Separator /> : null}
                <SettingsLinkRow
                  description={summary(kind)}
                  link={{
                    to: "/settings/notifications/$kind",
                    params: { kind },
                  }}
                  title={KIND_LABEL[kind].title}
                />
              </Fragment>
            ))}
            <AppRequestRoutingRow />
          </PageRows>
        )}
      </PageSection>
    );
  return (
    <UpdateRoutingSwitches
      allowed={allowed}
      configured={configured}
      routing={routing}
      save={save}
      shown={shown}
      toggle={toggle}
      transports={transports}
    />
  );
}

/** Today's design: every kind's switches in one section. */
function UpdateRoutingSwitches({
  routing,
  transports,
  save,
  configured,
  shown,
  allowed,
  toggle,
}: Omit<ReturnType<typeof useUpdateRouting>, "summary">) {
  const choosing =
    !routing.isPending &&
    !transports.isPending &&
    !routing.error &&
    shown.length > 0;
  return (
    <PageSection
      // Said only above the switches: above the empty state it would point at nothing to choose.
      description={choosing ? "Every update also stays in OpenBot." : undefined}
      title="Where updates go"
    >
      {routing.isPending || transports.isPending ? (
        <RoutingNotRead
          routing={routing}
          rows={UPDATE_KINDS.length}
          transports={transports}
        />
      ) : routing.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(routing.error, ROUTING_UNREAD)}
        </p>
      ) : shown.length === 0 ? (
        <NoChannels />
      ) : (
        <PageRows>
          {UPDATE_KINDS.map((kind, index) => (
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
                          configured(transport.id) &&
                          allowed(kind, transport.id)
                        }
                        disabled={save.isPending || !configured(transport.id)}
                        onCheckedChange={(checked) =>
                          toggle(kind, transport.id, checked)
                        }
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
          ))}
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

/** No channel can carry an update on this OpenBot: said once, with the way to set one up for whoever can. */
function NoChannels() {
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
   * OpenBot Desktop runs OpenBot on this computer, and every one of these channels needs OpenBot where the internet can
   * reach it (a phone, OpenTag, Twilio calling it). Its settings are the Desktop's own, so it gets no link to them.
   */
  const desktop = desktopShell() !== null;
  return (
    <PageEmpty
      action={
        setsUp && !desktop ? (
          // An anchor rather than Button: Base UI gives a rendered anchor role="button", and this is a link.
          <a
            className={cn(buttonVariants({ size: "sm", variant: "outline" }))}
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
        ? "Push, Slack, Microsoft Teams and text messages need OpenBot running on a server."
        : setsUp
          ? "Push, Slack, Microsoft Teams and text messages show up here once they're set up where OpenBot runs."
          : "Push, Slack, Microsoft Teams and text messages aren't available on this OpenBot yet."}
    </PageEmpty>
  );
}

/** One channel's switch as a row of its own, as the new design's page for a kind of update draws it. */
function ChannelRow({
  checked,
  disabled,
  label,
  name,
  onCheckedChange,
}: {
  checked: boolean;
  disabled: boolean;
  label: string;
  /** The switch's accessible name: what goes, and by which channel. */
  name: string;
  onCheckedChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle>
          <label htmlFor={id}>{label}</label>
        </ItemTitle>
      </ItemContent>
      <ItemActions>
        <Switch
          aria-label={name}
          checked={checked}
          disabled={disabled}
          id={id}
          onCheckedChange={onCheckedChange}
        />
      </ItemActions>
    </Item>
  );
}

/**
 * THE PAGE FOR ONE KIND OF UPDATE, in the new design (`/settings/notifications/$kind`): what the kind
 * is, then a switch per channel that can carry it. The same switches and the same saving as today's
 * section, one kind at a time.
 */
export function UpdateKindChannels({ kind }: { kind: UpdateKind }) {
  const { routing, transports, save, configured, shown, allowed, toggle } =
    useUpdateRouting();
  return (
    <>
      <PageSection title="Where updates go">
        {routing.isPending || transports.isPending ? (
          <RoutingNotRead routing={routing} rows={2} transports={transports} />
        ) : routing.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {loadFailure(routing.error, ROUTING_UNREAD)}
          </p>
        ) : shown.length === 0 ? (
          <NoChannels />
        ) : (
          <PageRows>
            {shown.map((transport, index) => (
              <Fragment key={transport.id}>
                {index > 0 ? <Separator /> : null}
                <ChannelRow
                  checked={
                    configured(transport.id) && allowed(kind, transport.id)
                  }
                  disabled={save.isPending || !configured(transport.id)}
                  label={transport.label}
                  name={`${KIND_LABEL[kind].title} by ${transport.label}`}
                  onCheckedChange={(checked) =>
                    toggle(kind, transport.id, checked)
                  }
                />
              </Fragment>
            ))}
          </PageRows>
        )}
        {save.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {failureSaid(save.error)}
          </p>
        ) : null}
      </PageSection>
      {shown.length > 0 ? (
        <PageSection description="Every update also stays in OpenBot." />
      ) : null}
    </>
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

export const APP_REQUESTS_ROW = {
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
 * Nor in the new design, where it is the last row of Where updates go ({@link AppRequestRoutingRow}).
 */
export function AppRequestRoutingSection() {
  const drawn = useRedesignDrawn();
  const { admin, routing, save } = useAppRequestRouting();
  const desktop = desktopShell() !== null;
  if (!admin || drawn) return null;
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
      {routing.isPending ? (
        <NotReadYet
          className="mt-4"
          loading="Loading where you hear about connector requests"
          read={routing}
          said={REQUESTS_UNREAD}
        />
      ) : routing.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(routing.error, REQUESTS_UNREAD)}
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
            ? "Requests wait in Admin → Connectors. Push, email, Slack, Microsoft Teams and text messages need OpenBot running on a server."
            : "Requests wait in Admin → Connectors. Push, email, Slack, Microsoft Teams and text messages show up here once they're set up where OpenBot runs."}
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

/** Where an admin hears about connector requests, read and changed. Asked only of an admin. */
function useAppRequestRouting() {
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
  const channels = routing.data?.channels ?? [];
  // The pressed switch from the frame it is pressed in, dimmed until saved.
  const route = save.isPending ? save.variables.route : routing.data?.route;
  const on = (channel: string) =>
    route !== undefined && allowedBy(route, channel);
  const toggle = (channel: string, checked: boolean) => {
    if (!routing.data) return;
    // A way this browser doesn't know can't be named in a change: it goes whole.
    const known = (APP_REQUEST_CHANNELS as readonly string[]).includes(channel);
    save.mutate({
      route: nextAppRequestRoute(
        routing.data.route,
        channels.map((each) => each.id),
        channel,
        checked,
      ),
      toggle: known
        ? { channel: channel as AppAccessRequestChannel, on: checked }
        : null,
    });
  };
  return { admin, routing, save, channels, on, toggle };
}

/** The new design's row for an admin's connector requests, last in Where updates go. */
function AppRequestRoutingRow() {
  const { admin, routing, channels, on } = useAppRequestRouting();
  if (!admin) return null;
  const going = channels.filter((channel) => on(channel.id));
  /*
   * The row always opens its page. Until where requests go is read, it says nothing beside its name;
   * once it can't be read (offline, a failure, or asked again), it says so, as its page does.
   */
  return (
    <>
      <Separator />
      <SettingsLinkRow
        description={
          valueUnknown(routing)
            ? loadFailure(
                routing.error ?? routing.failureReason,
                REQUESTS_UNREAD,
              )
            : routing.isPending || routing.error
              ? undefined
              : going.map((channel) => channel.title).join(" · ") ||
                "OpenBot only"
        }
        link={{
          to: "/settings/notifications/$kind",
          params: { kind: CONNECTOR_REQUESTS },
        }}
        title="Connector requests"
      />
    </>
  );
}

/** The address of the admin's connector requests among the kinds of update. */
export const CONNECTOR_REQUESTS = "connector-requests";

/**
 * The new design's page for an admin's connector requests: what they are, then a switch per way the
 * server can tell the admin. Anyone else is sent back to Notifications by the route.
 */
export function AppRequestChannels() {
  const { admin, routing, save, channels, on, toggle } = useAppRequestRouting();
  if (!admin) return null;
  return (
    <>
      <PageSection title="Where requests go">
        {routing.isPending ? (
          <NotReadYet
            className="mt-4"
            loading="Loading where you hear about connector requests"
            read={routing}
            rows={2}
            said={REQUESTS_UNREAD}
          />
        ) : routing.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {loadFailure(routing.error, REQUESTS_UNREAD)}
          </p>
        ) : channels.length === 0 ? (
          <PageEmpty icon={IconInbox} title="Requests stay in OpenBot">
            Requests wait in Admin → Connectors. Push, email, Slack, Microsoft
            Teams and text messages show up here once they're set up where
            OpenBot runs.
          </PageEmpty>
        ) : (
          <PageRows>
            {channels.map((channel, index) => (
              <Fragment key={channel.id}>
                {index > 0 ? <Separator /> : null}
                <ChannelRow
                  checked={on(channel.id)}
                  disabled={save.isPending}
                  label={channel.title}
                  name={`${APP_REQUESTS_ROW.title} by ${channel.title}`}
                  onCheckedChange={(checked) => toggle(channel.id, checked)}
                />
              </Fragment>
            ))}
          </PageRows>
        )}
        {save.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {failureSaid(save.error)}
          </p>
        ) : null}
      </PageSection>
      {channels.length > 0 ? (
        <PageSection description="Every connector request also waits in Admin → Connectors." />
      ) : null}
    </>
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
