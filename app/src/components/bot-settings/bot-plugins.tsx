import { useQueries, useQuery } from "@tanstack/react-query";
import { Link, type LinkOptions } from "@tanstack/react-router";
import { Fragment } from "react";
import { IconApps, IconChevronRight } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import { AppAccessAction } from "@/components/plugins/app-access-action";
import { ConnectorTile } from "@/components/plugins/connector-tile";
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
} from "@/lib/app-access/queries";
import { appsQueryOptions, catalogueQueryOptions } from "@/lib/apps/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { loadFailure } from "@/lib/load-failure";
import {
  connectionsQueryOptions,
  personalConnections,
} from "@/lib/plugins/queries";
import { useFollow } from "./rows";

/*
 * A BOT'S PLUGINS PAGE IN THE SIDE PANEL, as the design draws it: the connectors this Bot uses, under
 * its name, each with the account it uses; then "Add connector", every connector the organization
 * has, on or off, that this Bot doesn't use yet, each with its next step (Allow access, Connect
 * account, Request access) and the button that takes it.
 *
 * WHERE THE SECOND LIST COMES FROM. A Bot's apps (listBotApps) are only the apps it was given, so a
 * list drawn from them alone had nothing to add: the section never showed. The organization's
 * connectors are what Admin > Connectors lists (listApps, and the catalogue's entries nobody turned
 * on), and each one is read as it stands for this person on this Bot (getBotApp, the read a card in a
 * conversation makes), so the step and its button are the server's verdict, never worked out here.
 *
 * THE BUTTON IS THE ONE EVERY OTHER PLACE DRAWS (`AppAccessAction`): the same give, sign-in, key form
 * and request, with the same rules for owners, admins and members, as Claude's and ChatGPT's
 * connector lists offer Connect where a member may connect and Request where only an admin may turn
 * a connector on (support.claude.com/en/articles/11176164, help.openai.com/en/articles/11509118,
 * read 31 Dec 2026).
 */

/**
 * What a connector this Bot doesn't use yet needs next, in the design's words. `connected` is whether
 * the person has their own account on it. Said from the server's state and reason, so it names the
 * step the button beside it takes.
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

export function BotPluginsSections({ agent }: { agent: AgentProfile }) {
  const apps = useQuery(botAppsQueryOptions(agent.id));
  const connections = useQuery(connectionsQueryOptions());
  const follow = useFollow();
  if (apps.isPending) return null;
  if (apps.error)
    return (
      <p className="text-page-danger text-sm" role="alert">
        {loadFailure(
          apps.error,
          "Couldn't load this Bot's connectors. Try again in a moment.",
        )}
      </p>
    );
  const accounts = new Map(
    personalConnections(connections.data?.connections ?? []).map((row) => [
      row.serverId,
      row.accountName,
    ]),
  );
  const using = apps.data.filter((app) => app.granted);
  return (
    <>
      <PageSection title={agent.name}>
        {using.length === 0 ? (
          <PageEmpty icon={IconApps} title="No connectors yet">
            This Bot has no connected accounts.
          </PageEmpty>
        ) : (
          <PageRows>
            {using.map((app, index) => (
              <Fragment key={app.key}>
                {index > 0 ? <Separator /> : null}
                <ConnectorRow
                  app={app}
                  detail={accountWords(app, accounts.get(app.key))}
                  link={{ to: "/connections/$key", params: { key: app.key } }}
                  onFollow={follow}
                />
              </Fragment>
            ))}
          </PageRows>
        )}
      </PageSection>
      <AddConnector
        agentId={agent.id}
        connected={new Set(accounts.keys())}
        held={apps.data}
      />
    </>
  );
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
}: {
  agentId: string;
  connected: ReadonlySet<string>;
  held: readonly AppAccess[];
}) {
  const added = useQuery(appsQueryOptions());
  const catalogue = useQuery(catalogueQueryOptions());
  const role = useQuery(currentUserQueryOptions()).data?.role;
  const keys =
    added.data && catalogue.data
      ? offeredKeys(held, added.data, catalogue.data)
      : [];
  const reads = useQueries({
    queries: keys.map((key) => botAppQueryOptions(agentId, key)),
  });
  if (added.isPending || catalogue.isPending) return null;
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
          {loadFailure(
            failure,
            "Couldn't load every connector. Try again in a moment.",
          )}
        </p>
      ) : null}
      <PageRows>
        {offered.map((app, index) => (
          <Fragment key={app.key}>
            {index > 0 ? <Separator /> : null}
            <Item data-add-connector={app.key} data-app={app.key} size="sm">
              <ItemMedia className={CENTRED}>
                <ConnectorTile
                  appId={app.key}
                  logo={app.logo}
                  look="glyph"
                  name={app.displayName}
                />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{app.displayName}</ItemTitle>
                <ItemDescription data-next-step="">
                  {nextStep(app, { admin, connected: connected.has(app.key) })}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <AppAccessAction access={app} agentId={agentId} />
              </ItemActions>
            </Item>
          </Fragment>
        ))}
      </PageRows>
    </PageSection>
  );
}

/*
 * A row's mark centred on the row, as the design draws it. ItemMedia lifts its mark to the title
 * line when the row has a second line (`group-has-…:self-start`), and a plain `self-center` loses
 * to that variant, so the same variant is set back here.
 */
const CENTRED =
  "self-center group-has-data-[slot=item-description]/item:translate-y-0 group-has-data-[slot=item-description]/item:self-center";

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
        <ConnectorTile
          appId={app.key}
          logo={app.logo}
          look="glyph"
          name={app.displayName}
        />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{app.displayName}</ItemTitle>
        <ItemDescription>{detail}</ItemDescription>
      </ItemContent>
      <ItemActions>
        <IconChevronRight className="icon-chevron-right size-4 shrink-0 text-muted-foreground" />
      </ItemActions>
    </Item>
  );
}
