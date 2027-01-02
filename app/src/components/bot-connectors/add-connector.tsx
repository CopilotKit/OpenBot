import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { IconPlug, IconSearch } from "@/components/icons";
import { PageEmpty, PageRows } from "@/components/layout/page-shell";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { SearchInput } from "@/components/ui/search-input";
import { Separator } from "@/components/ui/separator";
import type { AgentProfile } from "@/lib/agents/queries";
import type { App } from "@/lib/api/generated/model";
import { appsQueryOptions } from "@/lib/apps/queries";
import { addBotConnectorMutationOptions } from "@/lib/bot-connectors/mutations";
import { botConnectorsQueryOptions } from "@/lib/bot-connectors/queries";
import { failureOf, failureSaid, loadFailure } from "@/lib/load-failure";
import { queryClient } from "@/query-client";
import type { ConnectorsPlace } from "./place";

/** More apps than this, and the list gets a search above it. */
const SEARCH_FROM = 8;

/**
 * Add connector (Bot admin): the organization's apps this Bot doesn't use yet, one row each with Add.
 * Adding puts every action at its default level (the server's), then goes back to Connectors with
 * the new app open. Its own screen, not a dialog (`openbot-screen-layout`, Screens, Not Dialogs).
 *
 * A list of rows with a search, as Apps and Admin's apps are, in place of a picker: each row carries
 * the app's mark and what it is, and adding is one press.
 */
export function AddConnector({
  agent,
  place = "bots",
}: {
  agent: AgentProfile;
  /** Where the Connectors it came from are drawn, and goes back to. */
  place?: ConnectorsPlace;
}) {
  const navigate = useNavigate();
  const apps = useQuery(appsQueryOptions());
  const onBot = useQuery(botConnectorsQueryOptions(agent.id));
  const add = useMutation(addBotConnectorMutationOptions(queryClient));
  const [search, setSearch] = useState("");

  if (apps.isPending || onBot.isPending) return null;
  if (apps.error || onBot.error)
    return (
      <p className="text-destructive text-sm" role="alert">
        {loadFailure(
          [apps.error, onBot.error],
          "Couldn't load available connectors.",
        )}
      </p>
    );
  const have = new Set(onBot.data.map((connector) => connector.appId));
  const offered = apps.data.filter((app) => !have.has(app.id));
  if (offered.length === 0)
    return (
      <PageEmpty icon={IconPlug} title="No more connectors to add">
        This Bot already has access to every connector your organization added.
      </PageEmpty>
    );
  const typed = search.trim().toLowerCase();
  const shown = typed
    ? offered.filter((app) =>
        `${app.title} ${app.summary}`.toLowerCase().includes(typed),
      )
    : offered;

  return (
    <div className="flex flex-col gap-3">
      {offered.length > SEARCH_FROM ? (
        <SearchInput
          aria-label="Search connectors"
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search connectors"
          value={search}
        />
      ) : null}
      {add.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(
            failureOf(add.error, "Couldn't add this connector. Try again."),
          )}
        </p>
      ) : null}
      {shown.length === 0 ? (
        <PageEmpty icon={IconSearch} title="No matches" />
      ) : (
        <PageRows className="mt-0">
          {shown.map((app, index) => (
            <Fragment key={app.id}>
              {index > 0 ? <Separator /> : null}
              <AppRow
                adding={add.isPending && add.variables?.appId === app.id}
                app={app}
                disabled={add.isPending}
                onAdd={() =>
                  add.mutate(
                    { botId: agent.id, appId: app.id },
                    {
                      onSuccess: (connector) =>
                        void (place === "bot-admin"
                          ? navigate({
                              to: "/bot-admin/$botId/connectors",
                              params: { botId: agent.id },
                              search: { open: connector.appId },
                            })
                          : navigate({
                              to: "/bots/$agentId/connectors",
                              params: { agentId: agent.id },
                              search: { open: connector.appId },
                            })),
                    },
                  )
                }
              />
            </Fragment>
          ))}
        </PageRows>
      )}
    </div>
  );
}

function AppRow({
  app,
  adding,
  disabled,
  onAdd,
}: {
  app: App;
  adding: boolean;
  disabled: boolean;
  onAdd: () => void;
}) {
  return (
    <Item data-app={app.id} size="sm">
      <ItemMedia variant="icon">
        <PluginLogo appId={app.id} logo={app.logo} name={app.title} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{app.title}</ItemTitle>
        {app.summary ? <ItemDescription>{app.summary}</ItemDescription> : null}
      </ItemContent>
      <ItemActions>
        <Button
          aria-label={`Add ${app.title}`}
          disabled={disabled}
          onClick={onAdd}
          size="sm"
          variant="outline"
        >
          {adding ? "Adding…" : "Add"}
        </Button>
      </ItemActions>
    </Item>
  );
}
