import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import * as React from "react";
import {
  IconApps,
  IconBrandGoogleDrive,
  IconBrandNotion,
  IconChevronRight,
  IconCircleCheck,
  IconPlug,
  IconPlus,
} from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { RowMark } from "@/components/layout/row-mark";
import {
  AccessRequestsSection,
  usePendingRequestCounts,
} from "@/components/plugins/access-requests";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  appSetupQueryOptions,
  appsQueryOptions,
  catalogueQueryOptions,
} from "@/lib/apps/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { mayAddApps } from "@/lib/auth/roles";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { loadFailure } from "@/lib/load-failure";
import { useManagePaths } from "@/lib/manage-paths";
import {
  directoryProvider,
  moreAppsRow,
  moreAppsSectionDescription,
} from "@/lib/plugins/provider-vocabulary";
import {
  type CatalogueItem,
  connectionsQueryOptions,
  type PluginServer,
  personalConnections,
} from "@/lib/plugins/queries";
import { toolsListError } from "@/lib/plugins/tools-error";

/**
 * What this deployment can reach, as one list per state.
 *
 * This screen used to be three tabs: a catalogue of what could be added, a second tab for what had
 * been, and skills. Answering one question about one vendor — is Drive available, and what can it
 * do — meant visiting two of them, and the third was a different kind of thing altogether. Two
 * lists say the same thing in one read: what is connected, and what else there is.
 *
 * Every row goes to that vendor's own page, because what a connector needs configured is not the
 * same from one vendor to the next. A token, an OAuth client, an instance hostname, and a grant per
 * tool per Bot do not fit on a row, and the previous screen's attempt to fit them made a page that
 * scrolled sideways.
 *
 * Drawn under Admin in the team edition and under Settings in the personal one: see `manage-paths`.
 */

/**
 * A vendor's own mark where the icon set ships one. Everything else draws the server's logo, or its
 * initial: a server an administrator added by URL has no catalogue entry and so no mark of its own,
 * and a column of identical plugs would tell one vendor from another no better than no icon at all.
 */
const MARKS: Record<string, React.ComponentType<{ className?: string }>> = {
  "google-drive": IconBrandGoogleDrive,
  notion: IconBrandNotion,
};

function VendorMark({
  id,
  logo,
  name,
}: {
  id: string;
  logo?: string | null;
  name: string;
}) {
  const Brand = MARKS[id];
  if (Brand) return <Brand className="size-4" />;
  return <PluginLogo logo={logo} name={name} />;
}

/**
 * What a connected row says on the right.
 *
 * The current answer rather than the field's name, which is what the layout skill asks of a summary:
 * "4 tools · 2 Bots" tells an administrator where this vendor stands, and "Tools" would not.
 *
 * A vendor reached as the person asking is a special case worth its own words. It can be fully
 * configured — client registered, tools listed — and still answer nothing, because the thing that
 * reads anything is a grant belonging to whoever is asking. "Not connected" is about you, not about
 * the deployment.
 */
function summaryFor(
  server: PluginServer,
  /**
   * The vendor's auth kind, from the catalogue rather than the server record.
   *
   * A server row says what this deployment has stored; whose credential reaches it is a fact about
   * the vendor. Undefined for a server added by URL, which has no catalogue entry and is therefore
   * never reached as a person.
   */
  auth: CatalogueItem["auth"] | undefined,
  youConnected: boolean,
): string {
  if (auth === "user-oauth" && !youConnected) return "Not connected";
  if (server.tools.length === 0) return "No tools yet";

  const bots = new Set(server.tools.flatMap((tool) => tool.grantedTo)).size;
  const tools = `${server.tools.length} ${server.tools.length === 1 ? "tool" : "tools"}`;
  if (bots === 0) return `${tools} · no Bots`;
  return `${tools} · ${bots} ${bots === 1 ? "Bot" : "Bots"}`;
}

/**
 * `children` are sections only the team edition's Admin adds below the page's own (the admin's
 * controls for these). The personal edition's Settings renders this page with none.
 */
export function PluginsListPage({
  children,
  request,
}: {
  children?: React.ReactNode;
  /** The request a notice about it opened: Admin, Apps' `?request=`. */
  request?: string;
} = {}) {
  const paths = useManagePaths();
  const edition = useQuery(deploymentCapabilitiesQueryOptions()).data?.edition;
  const role = useQuery(currentUserQueryOptions()).data?.role;
  // Offered to exactly the people Connections offers its Add custom MCP to.
  const mayAddServer = mayAddApps(edition === "personal", role);
  const plugins = useQuery(appsQueryOptions());
  const catalogue = useQuery(catalogueQueryOptions());
  const setup = useQuery(appSetupQueryOptions());
  const connections = useQuery(connectionsQueryOptions());
  /*
   * Requests waiting per app, so an administrator sees which app somebody is asking about from the
   * list, without opening each one. Every request is also listed in full above the lists.
   */
  const requestCounts = usePendingRequestCounts();
  // A NAME for the "More apps" row, which cannot be read off a row that may not exist yet.
  const provider = directoryProvider(setup.data);
  const moreApps = moreAppsRow(
    provider,
    setup.data?.directoryAvailable ?? false,
    undefined,
    paths.hosted,
  );

  /*
   * PERSONAL ONLY: a Shared app's connection is the deployment's standing account, not something
   * the signed-in admin connected themselves. Reading it into this set would mark that row "you
   * connected" on a deployment-wide list where nobody connected anything personally.
   */
  const connected = new Set(
    personalConnections(connections.data?.connections ?? []).map(
      (row) => row.serverId,
    ),
  );
  const added = new Set((plugins.data ?? []).map((s) => s.id));
  const explore = (catalogue.data ?? []).filter(
    (entry) => !added.has(entry.key),
  );
  /** Keyed by catalogue key, which is also the server id, so a row can ask how it is reached. */
  const authByKey = new Map(
    (catalogue.data ?? []).map((entry) => [entry.key, entry.auth]),
  );

  return (
    <PageShell
      /*
       * The page's one verb, as on Connections: an MCP server OpenBot doesn't list, added by its
       * address. The same form, opened from here, so an admin finds it where apps are set up.
       */
      action={
        mayAddServer ? (
          <Button
            render={(props) => <Link {...props} to="/admin/plugins/new" />}
            size="sm"
            variant="outline"
          >
            <IconPlus />
            Add custom MCP
          </Button>
        ) : undefined
      }
      description="Connect services for your company, then choose which Bots can use each service’s tools."
      title="Apps"
    >
      {/* Pending, error, empty, rows — pending first, so no sentence asserts anything mid-fetch. */}
      {plugins.isPending || catalogue.isPending ? null : plugins.error ||
        catalogue.error ? (
        <p className="mt-12 text-destructive text-sm" role="alert">
          {loadFailure(
            [plugins.error, catalogue.error],
            "Couldn't load apps. Try again in a moment.",
          )}
        </p>
      ) : (
        <>
          {/*
           * First, because each one is somebody waiting. All of them, not only those about an app
           * that is connected: an app nobody has switched on has no page of its own to list them on.
           */}
          <AccessRequestsSection focus={request} />

          <PageSection
            description="Added for everybody. Open one to set it up and choose which Bots get its tools."
            title="Connected"
          >
            {plugins.data?.length === 0 ? (
              <PageEmpty icon={IconPlug} title="Nothing connected yet">
                Pick one from the list below.
              </PageEmpty>
            ) : (
              <PageRows
                // Each app is told apart by its own mark, so the tiles stay.
                icons
              >
                {plugins.data?.map((server, index) => {
                  const note = toolsListError(server.lastError, {
                    title: server.title,
                    personal: edition === "personal",
                  });
                  return (
                    <React.Fragment key={server.id}>
                      {/*
                       * A real link with no children. `useRender` merges props, and children passed
                       * here replace the row's own — the media, content and actions all vanish and
                       * the row draws empty. Its accessible name comes from the title inside it.
                       */}
                      <Item
                        data-testid={`plugin-${server.id}`}
                        render={<Link {...paths.plugin(server.id)} />}
                        size="sm"
                      >
                        <RowMark>
                          <VendorMark
                            id={server.id}
                            logo={server.logo}
                            name={server.title}
                          />
                        </RowMark>
                        <ItemContent>
                          <ItemTitle>{server.title}</ItemTitle>
                          {/*
                           * The vendor's last failure takes the description's place when there is
                           * one. A server with no tools and no explanation reads as a server that
                           * offers nothing, which sends somebody looking in the wrong place. Red
                           * only for a failure: an app waiting for somebody to connect is not one.
                           */}
                          <ItemDescription
                            className={
                              note?.error ? "text-destructive" : undefined
                            }
                          >
                            {note?.text ?? server.summary}
                          </ItemDescription>
                        </ItemContent>
                        <ItemActions>
                          <PendingRequests
                            count={requestCounts?.byApp[server.id] ?? 0}
                          />
                          <span className="text-muted-foreground text-xs">
                            {summaryFor(
                              server,
                              authByKey.get(server.id),
                              connected.has(server.id),
                            )}
                          </span>
                          <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                        </ItemActions>
                      </Item>
                      {index !== (plugins.data?.length ?? 0) - 1 && (
                        <Separator />
                      )}
                    </React.Fragment>
                  );
                })}
              </PageRows>
            )}
          </PageSection>

          <PageSection
            description="Reviewed, first-party servers. Open one to connect it."
            title="Explore apps"
          >
            {explore.length === 0 ? (
              <PageEmpty icon={IconCircleCheck} title="All connected">
                Every app in the catalogue is connected.
              </PageEmpty>
            ) : (
              <PageRows
                // Each app is told apart by its own mark, so the tiles stay.
                icons
              >
                {explore.map((entry: CatalogueItem, index) => {
                  return (
                    <React.Fragment key={entry.key}>
                      <Item
                        data-testid={`plugin-${entry.key}`}
                        render={<Link {...paths.plugin(entry.key)} />}
                        size="sm"
                      >
                        <RowMark>
                          <VendorMark id={entry.key} name={entry.title} />
                        </RowMark>
                        <ItemContent>
                          <ItemTitle>{entry.title}</ItemTitle>
                          <ItemDescription>{entry.summary}</ItemDescription>
                        </ItemContent>
                        <ItemActions>
                          <PendingRequests
                            count={requestCounts?.byApp[entry.key] ?? 0}
                          />
                          <span className="text-muted-foreground text-xs">
                            Not connected
                          </span>
                          <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                        </ItemActions>
                      </Item>
                      {index !== explore.length - 1 && <Separator />}
                    </React.Fragment>
                  );
                })}
              </PageRows>
            )}
          </PageSection>

          <PageSection
            description={moreAppsSectionDescription(provider)}
            title="More apps"
          >
            <PageRows>
              {/*
               * The row states the setting rather than hiding the feature. A deployment with no
               * Composio key still says that Composio is a thing this build can do and names the
               * variable that turns it on — a section that simply vanished would leave an
               * administrator with nothing to search for, and nothing to tell them the handful of
               * connectors above is not the whole story.
               */}
              {moreApps.linked ? (
                <Item
                  data-testid="plugin-directory"
                  /* The ACTIVE provider's own directory, by the provider rather than a path
                     written here: a hard-coded path is the lowercase spelling of a vendor name,
                     which is how this row pointed every Arcade deployment at a screen that
                     redirected it straight back. `brokerDirectory` names only routes the
                     generated route tree has, so a path no route answers does not compile. */
                  render={<Link {...paths.brokerDirectory(provider)} />}
                  size="sm"
                >
                  <RowMark>
                    <IconApps className="size-4" />
                  </RowMark>
                  <ItemContent>
                    <ItemTitle>{moreApps.title}</ItemTitle>
                    <ItemDescription>{moreApps.description}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  </ItemActions>
                </Item>
              ) : (
                /* No chevron and no link: the row goes nowhere, because there is nowhere to go
                   until the key is set. */
                <Item data-testid="plugin-directory" size="sm">
                  <RowMark>
                    <IconApps className="size-4" />
                  </RowMark>
                  <ItemContent>
                    <ItemTitle>{moreApps.title}</ItemTitle>
                    <ItemDescription>{moreApps.description}</ItemDescription>
                  </ItemContent>
                </Item>
              )}
            </PageRows>
          </PageSection>
        </>
      )}
      {children}
    </PageShell>
  );
}

/**
 * "2 requests", beside a row's summary, in the foreground colour so it is the first thing on the
 * row that reads as something to do. Nothing at zero: a count of nothing on every row is noise.
 */
function PendingRequests({ count }: { count: number }) {
  if (count === 0) return null;
  return (
    <span className="font-medium text-foreground text-xs tabular-nums">
      {count} {count === 1 ? "request" : "requests"}
    </span>
  );
}
