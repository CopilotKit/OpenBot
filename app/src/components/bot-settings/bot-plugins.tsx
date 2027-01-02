import { useQueries, useQuery } from "@tanstack/react-query";
import { Link, type LinkOptions } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import {
  BotAppSwitch,
  useYourConnectorSwitches,
  type YourConnectorRow,
  yourConnectorRows,
  yoursSaid,
} from "@/components/bot-profile/access";
import { IconApps, IconChevronRight } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { RowArrow, RowArrowLink } from "@/components/layout/row-arrow";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import type { AgentProfile } from "@/lib/agents/queries";
import {
  type AppAccess,
  botAppQueryOptions,
  botAppsQueryOptions,
  giveableAppsQueryOptions,
} from "@/lib/app-access/queries";
import { appsQueryOptions, catalogueQueryOptions } from "@/lib/apps/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import {
  connectionsQueryOptions,
  personalConnections,
} from "@/lib/plugins/queries";
import {
  NotReadYet,
  ValueUnknownLine,
  valueUnknown,
} from "@/lib/value-unknown";
import { openBotConnector, PluginsMark } from "./bot-connector-page";
import { useFollow } from "./rows";

const APPS_UNREAD =
  "Couldn't load this Bot's connectors. Try again in a moment.";
const GIVEABLE_UNREAD = "Couldn't load your connectors. Try again in a moment.";
const EVERY_CONNECTOR_UNREAD =
  "Couldn't load every connector. Try again in a moment.";

/*
 * A BOT'S PLUGINS PAGE IN THE SIDE PANEL, as the design draws it: the connectors this Bot uses, under
 * its name, each with the account it uses; then "Add connector", every connector the organization
 * has, on or off, that this Bot doesn't use yet, each with its next step (Allow access, Connect
 * account, Request access) and a chevron. Each row opens the connector's page for the Bot
 * (bot-connector-page.tsx), where the button that takes the step is: a row with a chevron opens
 * something, so a press on it never gives, connects or asks at once.
 *
 * WHERE THE SECOND LIST COMES FROM. A Bot's apps (listBotApps) are only the apps it was given, so a
 * list drawn from them alone had nothing to add: the section never showed. The organization's
 * connectors are what Admin > Connectors lists (listApps, and the catalogue's entries nobody turned
 * on), and each one is read as it stands for this person on this Bot (getBotApp, the read a card in a
 * conversation makes), so the step and its button are the server's verdict, never worked out here.
 *
 * THE PAGE'S BUTTON IS THE ONE EVERY OTHER PLACE DRAWS (`AppAccessAction`): the same give, sign-in, key form
 * and request, with the same rules for owners, admins and members, as Claude's and ChatGPT's
 * connector lists offer Connect where a member may connect and Request where only an admin may turn
 * a connector on (support.claude.com/en/articles/11176164, help.openai.com/en/articles/11509118,
 * read 31 Dec 2026).
 */

/**
 * What a connector this Bot doesn't use yet needs next, in the design's words. `connected` is whether
 * the person has their own account on it. Said from the server's state and reason, so it names the
 * step the button on its page takes.
 */
export function nextStep(
  app: AppAccess,
  { admin, connected }: { admin: boolean; connected: boolean },
): string {
  if (app.cannotConnect) return app.cannotConnect;
  if (app.request) return "Requested";
  if (
    app.state === "not_connected" ||
    app.state === "reconnect" ||
    app.needsConnect
  )
    return "Connect account";
  if (
    app.state === "shared_not_connected" ||
    app.state === "shared_not_approved"
  )
    return "Request access";
  // The owner's own give: the server has said whether a sign-in comes first (`needsConnect`).
  if (app.state === "owner_grantable") return "Allow access";
  // An admin takes the step itself, and so does the person the server says it is theirs.
  const theirs =
    admin ||
    (app.restrictedBy === null &&
      (app.state === "not_granted" || app.state === "disabled"));
  if (!theirs) return "Request access";
  // Turning it on for the Bot goes on to their own sign-in where it runs on their own account.
  if (app.account === "personal" && !connected) return "Connect account";
  return "Allow access";
}

/** Whose account a connector this Bot uses goes out on, as its row says it. */
export function accountWords(
  app: AppAccess,
  accountName: string | null | undefined,
): string {
  if (app.account === "shared") return "Shared account";
  if (app.account === "deployment") return "No account needed";
  if (app.accountHolder === "owner") return "The Bot owner's account";
  return accountName || "Your account";
}

/**
 * The organization's connectors this Bot doesn't use, by key: every app added here, and every
 * catalogue entry nobody turned on, as Admin > Connectors lists them, with any app the Bot was given
 * that is now turned off. What the Bot uses is left out.
 */
export function offeredKeys(
  held: readonly AppAccess[],
  added: readonly { id: string }[],
  catalogue: readonly { key: string }[],
): string[] {
  const using = new Set(
    held.filter((app) => app.granted).map((app) => app.key),
  );
  const keys = [
    ...added.map((app) => app.id),
    ...catalogue.map((entry) => entry.key),
    ...held.filter((app) => !app.granted).map((app) => app.key),
  ];
  return [...new Set(keys)].filter((key) => !using.has(key));
}

/*
 * YOUR CONNECTORS' SWITCHES, KEPT FROM TODAY'S BOT PAGE. On your own Bot, each of your connectors it
 * uses has a switch, "Let {Bot} use {connector}", as today's Connectors page of a Bot draws them under
 * Your connectors (`bot-profile/access.tsx`): the same list (`yourConnectorRows`), the same rules
 * (your own Bot only, never in the personal edition, an admin's give locked on) and the same write.
 * The design's own switch for this choice is its connector page's "Use my work account".
 *
 * WHERE EACH ROW IS. The design's lists hold: what the Bot uses under its name, and one of yours it
 * doesn't under Add connector, with Allow access. A switch pressed here keeps its row, on or off,
 * under the Bot's name until the page closes (`kept`), so a switch never leaves from under the
 * pointer; the page opened again draws the lists as the design does. The row keeps the way to the
 * connector's page, as a chevron of its own beside the switch, since a switch inside a link is two
 * controls answering one click.
 */

/** One row under the Bot's name: a connector it uses, or one of yours with its switch. */
type BotConnector = {
  key: string;
  displayName: string;
  logo: string | null;
  /** What the Bot's apps read says of it, where it lists it. */
  access?: AppAccess;
  /** Your connector's switch, on your own Bot. */
  yours?: YourConnectorRow;
};

export function BotPluginsSections({ agent }: { agent: AgentProfile }) {
  const apps = useQuery(botAppsQueryOptions(agent.id));
  const connections = useQuery(connectionsQueryOptions());
  const switches = useYourConnectorSwitches(agent);
  const giveable = useQuery({
    ...giveableAppsQueryOptions(),
    enabled: switches === true,
  });
  // The last switch the server refused, said once for the section. Each switch writes on its own.
  const [refused, setRefused] = useState<Error | null>(null);
  // The connectors whose switch was pressed here: their rows stay where they are, on or off.
  const [kept, setKept] = useState<ReadonlySet<string>>(() => new Set());
  const follow = useFollow();
  /*
   * Drawn once the Bot's connectors, and your connectors where they have switches, are read, so no
   * row arrives late and moves the page. Never held on the edition alone: its read can start again
   * (a new organization, a refetch), and the page once drawn went blank while it did. Until it is
   * known, rows are drawn as links and gain their switch in place.
   */
  if (apps.isPending)
    return (
      <NotReadYet
        className="text-page-danger"
        loading="Loading this Bot's connectors"
        read={apps}
        rows={3}
        said={APPS_UNREAD}
      />
    );
  // Your connectors can't be read (offline, or asked again after a failure): said, and the rest drawn.
  const giveableUnknown = switches === true && valueUnknown(giveable);
  if (switches && giveable.isPending && !giveableUnknown)
    return (
      <NotReadYet
        loading="Loading your connectors"
        read={giveable}
        rows={3}
        said={GIVEABLE_UNREAD}
      />
    );
  if (apps.error)
    return (
      <p className="text-page-danger text-sm" role="alert">
        {loadFailure(apps.error, APPS_UNREAD)}
      </p>
    );
  const accounts = new Map(
    personalConnections(connections.data?.connections ?? []).map((row) => [
      row.serverId,
      row.accountName,
    ]),
  );
  const yours = switches
    ? yourConnectorRows(giveable.data ?? [], apps.data)
    : [];
  const rows = botConnectors(apps.data, yours, kept);
  return (
    <>
      <PageSection title={agent.name}>
        {refused ? (
          <p className="text-page-danger text-sm" role="alert">
            {failureSaid(refused)}
          </p>
        ) : null}
        {/* Without your connectors, their switches can't be drawn: said, and the rest drawn. */}
        {switches && (giveable.error || giveableUnknown) ? (
          <p className="text-page-danger text-sm" role="alert">
            {loadFailure(
              giveable.error ?? giveable.failureReason,
              GIVEABLE_UNREAD,
            )}
          </p>
        ) : null}
        {rows.length === 0 ? (
          <PageEmpty icon={IconApps} title="No connectors yet">
            This Bot has no connected accounts.
          </PageEmpty>
        ) : (
          <PageRows>
            {rows.map((row, index) => (
              <Fragment key={row.key}>
                {index > 0 ? <Separator /> : null}
                {row.yours ? (
                  <SwitchRow
                    agent={agent}
                    detail={
                      row.yours.locked
                        ? "An admin gave it to this Bot."
                        : row.yours.granted && row.access
                          ? accountWords(row.access, accounts.get(row.key))
                          : `${agent.name} can't use ${yoursSaid(row.yours)}.`
                    }
                    onFollow={follow}
                    onPress={() => {
                      setRefused(null);
                      setKept((was) => new Set(was).add(row.key));
                    }}
                    onRefused={setRefused}
                    row={row.yours}
                  />
                ) : row.access ? (
                  <ConnectorRow
                    app={row.access}
                    detail={accountWords(row.access, accounts.get(row.key))}
                    link={connectorLink(row.key)}
                    onFollow={follow}
                  />
                ) : null}
              </Fragment>
            ))}
          </PageRows>
        )}
      </PageSection>
      <AddConnector
        agentId={agent.id}
        connected={new Set(accounts.keys())}
        held={apps.data}
        switched={kept}
      />
    </>
  );
}

/**
 * The rows under the Bot's name, by name: every connector it uses, each of yours with its switch,
 * and any of yours whose switch was pressed here (`kept`), on or off, so it stays where it was.
 */
export function botConnectors(
  held: readonly AppAccess[],
  yours: readonly YourConnectorRow[],
  kept: ReadonlySet<string>,
): BotConnector[] {
  const rows = new Map<string, BotConnector>();
  for (const app of held)
    if (app.granted)
      rows.set(app.key, {
        key: app.key,
        displayName: app.displayName,
        logo: app.logo,
        access: app,
      });
  for (const row of yours)
    if (row.granted || rows.has(row.key) || kept.has(row.key))
      rows.set(row.key, {
        key: row.key,
        displayName: row.access?.displayName ?? row.displayName,
        logo: row.access?.logo ?? row.logo,
        access: row.access ?? rows.get(row.key)?.access,
        yours: row,
      });
  return [...rows.values()].sort((a, b) =>
    a.displayName.localeCompare(b.displayName, undefined, {
      sensitivity: "base",
    }),
  );
}

function connectorLink(key: string): LinkOptions {
  return { to: "/connections/$key", params: { key } };
}

/**
 * "Add connector": each of the organization's connectors this Bot doesn't use, read as it stands for
 * this person on this Bot, with its next step. Drawn once every one is read, so rows never arrive
 * one by one and move the page.
 */
function AddConnector({
  agentId,
  connected,
  held,
  switched,
}: {
  agentId: string;
  connected: ReadonlySet<string>;
  held: readonly AppAccess[];
  /** Your connectors with a switch under the Bot's name, not offered again here. */
  switched: ReadonlySet<string>;
}) {
  const added = useQuery(appsQueryOptions());
  const catalogue = useQuery(catalogueQueryOptions());
  const role = useQuery(currentUserQueryOptions()).data?.role;
  const panel = useSidePanel();
  const keys =
    added.data && catalogue.data
      ? offeredKeys(held, added.data, catalogue.data).filter(
          (key) => !switched.has(key),
        )
      : [];
  const reads = useQueries({
    queries: keys.map((key) => botAppQueryOptions(agentId, key)),
  });
  /*
   * Not all read yet: nothing while they are on their way (the section may have nothing to offer),
   * and the section's line once one can't be read (offline, or asked again after a failure), so a
   * missing Add connector never reads as nothing to add.
   */
  if (added.isPending || catalogue.isPending)
    return valueUnknown(added) || valueUnknown(catalogue) ? (
      <PageSection title="Add connector">
        {valueUnknown(added) ? (
          <NotReadYet
            className="text-page-danger"
            loading="Loading connectors"
            read={added}
            said={EVERY_CONNECTOR_UNREAD}
          />
        ) : (
          <NotReadYet
            className="text-page-danger"
            loading="Loading connectors"
            read={catalogue}
            said={EVERY_CONNECTOR_UNREAD}
          />
        )}
      </PageSection>
    ) : null;
  // One still waiting and unreadable; one that gave up is said below with the rows that did read.
  const unknownRead = reads.find(
    (read) => read.isPending && valueUnknown(read),
  );
  if (unknownRead)
    return (
      <PageSection title="Add connector">
        <ValueUnknownLine
          className="text-page-danger"
          read={unknownRead}
          said={EVERY_CONNECTOR_UNREAD}
        />
      </PageSection>
    );
  if (reads.some((read) => read.isPending)) return null;
  const failure = [added.error, catalogue.error, ...reads.map((r) => r.error)];
  const offered = reads
    .flatMap((read) => (read.data && !read.data.granted ? [read.data] : []))
    .sort((a, b) =>
      a.displayName.localeCompare(b.displayName, undefined, {
        sensitivity: "base",
      }),
    );
  if (offered.length === 0 && failure.every((error) => !error)) return null;
  const admin = isOrganizationAdmin(role);
  return (
    <PageSection title="Add connector">
      {failure.some(Boolean) ? (
        <p className="text-page-danger text-sm" role="alert">
          {loadFailure(failure, EVERY_CONNECTOR_UNREAD)}
        </p>
      ) : null}
      <PageRows>
        {offered.map((app, index) => (
          <Fragment key={app.key}>
            {index > 0 ? <Separator /> : null}
            <AddRow
              app={app}
              onOpen={() =>
                openBotConnector(
                  panel,
                  { botId: agentId, chatId: panel.current?.chat ?? null },
                  app.key,
                  app.displayName,
                )
              }
              step={nextStep(app, { admin, connected: connected.has(app.key) })}
            />
          </Fragment>
        ))}
      </PageRows>
    </PageSection>
  );
}

/**
 * One connector this Bot doesn't use yet, as the design draws it: its mark, its name, its next step,
 * and a chevron. The whole row is one press, named by the connector and its step ("Gmail, Allow
 * access"), and it opens the connector's page for the Bot, where the button that takes the step is.
 */
function AddRow({
  app,
  step,
  onOpen,
}: {
  app: AppAccess;
  step: string;
  onOpen: () => void;
}) {
  return (
    <Item
      aria-label={`${app.displayName}, ${step}`}
      data-add-connector={app.key}
      data-app={app.key}
      render={<button onClick={onOpen} type="button" />}
      size="sm"
    >
      <ItemMedia className={CENTRED}>
        <PluginsMark appId={app.key} logo={app.logo} name={app.displayName} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{app.displayName}</ItemTitle>
        <ItemDescription data-next-step="">{step}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <IconChevronRight className="icon-chevron-right size-4 shrink-0 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}

/*
 * A row's mark centred on the row, as the design draws it. ItemMedia lifts its mark to the title
 * line when the row has a second line (`group-has-…:self-start`), and a plain `self-center` loses
 * to that variant, so the same variant is set back here.
 */
const CENTRED =
  "self-center group-has-data-[slot=item-description]/item:translate-y-0 group-has-data-[slot=item-description]/item:self-center";

/**
 * One of your connectors on your own Bot: its mark, its name, what the Bot has of it, its switch, and
 * the way to the connector's page.
 */
function SwitchRow({
  agent,
  row,
  detail,
  onFollow,
  onPress,
  onRefused,
}: {
  agent: AgentProfile;
  row: YourConnectorRow;
  detail: string;
  onFollow: () => void;
  onPress: () => void;
  onRefused: (error: Error) => void;
}) {
  const name = row.access?.displayName ?? row.displayName;
  return (
    <Item data-app={row.key} data-your-connector="" size="sm">
      <ItemMedia className={CENTRED}>
        <PluginsMark
          appId={row.key}
          logo={row.access?.logo ?? row.logo}
          name={name}
        />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{name}</ItemTitle>
        <ItemDescription>{detail}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <BotAppSwitch
          agentId={agent.id}
          app={row.key}
          granted={row.granted}
          label={`Let ${agent.name} use ${name}`}
          locked={row.locked}
          onPress={onPress}
          onRefused={onRefused}
        />
        <RowArrowLink
          label={`Open ${name}`}
          link={connectorLink(row.key)}
          onClick={onFollow}
        />
      </ItemActions>
    </Item>
  );
}

/** One connector this Bot uses: its mark, its name, whose account it uses, and the way to it. */
function ConnectorRow({
  app,
  detail,
  link,
  onFollow,
}: {
  app: AppAccess;
  detail: string;
  link: LinkOptions;
  onFollow: () => void;
}) {
  return (
    <Item
      data-app={app.key}
      render={<Link {...link} onClick={onFollow} />}
      size="sm"
    >
      {/* One box for every mark, so each name starts in the same place; centred on the row. */}
      <ItemMedia className={CENTRED}>
        <PluginsMark appId={app.key} logo={app.logo} name={app.displayName} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{app.displayName}</ItemTitle>
        <ItemDescription>{detail}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <RowArrow />
      </ItemActions>
    </Item>
  );
}
