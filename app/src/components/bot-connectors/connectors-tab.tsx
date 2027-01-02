import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { IsolatedRow } from "@/components/bot-profile/setup";
import {
  IconChevronDown,
  IconChevronUp,
  IconLock,
  IconPlug,
  IconPlus,
} from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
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
import { Separator } from "@/components/ui/separator";
import { botChange } from "@/lib/agents/form";
import { updateAgentMutationOptions } from "@/lib/agents/mutations";
import type { AgentProfile } from "@/lib/agents/queries";
import { updateBotConnectorLevelsMutationOptions } from "@/lib/bot-connectors/mutations";
import {
  type ActionLevel,
  type BotConnector,
  type BotConnectorAction,
  type BotConnectorSummary,
  botConnectorQueryOptions,
  botConnectorsQueryOptions,
  countsInWords,
  levelOf,
  lockedBy,
  readsOnly,
  resettable,
} from "@/lib/bot-connectors/queries";
import { failureOf, failureSaid, loadFailure } from "@/lib/load-failure";
import { toolInWords } from "@/lib/plugins/tool-words";
import { queryClient } from "@/query-client";
import { BotAppRequestsSection } from "./app-requests";
import { LevelBadge, LevelMenu } from "./levels";
import type { ConnectorsPlace } from "./place";

/** Atai's words for the Bot's own computer, on the switch that drives `Bot.isolated`. */
export const PRIVATE_COMPUTER = {
  title: "Private computer for this Bot",
  description:
    "Each person gets their own computer with a browser, used only by this Bot. Files and sign-ins stay between conversations.",
};

/**
 * A Bot's Connectors (Bot admin): every app it uses, one row each, opening to its actions grouped
 * Read and Write, each with one level (Allowed, Ask first or Off); then the apps people asked for
 * it from chat; then the Bot's own computer.
 *
 * Self-contained: Bot admin's Bot page mounts it as its Connectors tab, and the route
 * `/bots/$agentId/connectors` draws it for anybody who reads the Bot without setting it up. A level is the server's answer: the
 * row's count and every action's level are drawn from it, never worked out here.
 */
export function ConnectorsTab({
  agent,
  open,
  place = "bots",
}: {
  agent: AgentProfile;
  /** An app to show open, as after Add connector. */
  open?: string;
  /** Where the tab is drawn, which is where Add connector opens. */
  place?: ConnectorsPlace;
}) {
  const connectors = useQuery(botConnectorsQueryOptions(agent.id));
  const [opened, setOpened] = useState<ReadonlySet<string>>(
    () => new Set(open ? [open] : []),
  );
  const toggle = (appId: string) =>
    setOpened((was) => {
      const next = new Set(was);
      if (next.has(appId)) next.delete(appId);
      else next.add(appId);
      return next;
    });
  const add = agent.canManage ? (
    <Button
      render={
        place === "bot-admin" ? (
          <Link
            params={{ botId: agent.id }}
            to="/bot-admin/$botId/connectors/new"
          />
        ) : (
          <Link
            params={{ agentId: agent.id }}
            to="/bots/$agentId/connectors/new"
          />
        )
      }
      size="sm"
      variant="outline"
    >
      <IconPlus />
      Add connector
    </Button>
  ) : null;

  return (
    <>
      <PageSection action={add} title="Connectors">
        {connectors.isPending ? null : connectors.error ? (
          <p className="mt-2 text-destructive text-sm" role="alert">
            {loadFailure(
              connectors.error,
              "Couldn't load this Bot's connectors.",
            )}
          </p>
        ) : connectors.data.length === 0 ? (
          <PageEmpty action={add} icon={IconPlug} title="No connectors yet">
            Add a connector to give this Bot access to a service.
          </PageEmpty>
        ) : (
          <PageRows>
            {connectors.data.map((connector, index) => (
              <Fragment key={connector.appId}>
                {index > 0 ? <Separator /> : null}
                <ConnectorRow
                  agentId={agent.id}
                  connector={connector}
                  onToggle={() => toggle(connector.appId)}
                  open={opened.has(connector.appId)}
                />
              </Fragment>
            ))}
          </PageRows>
        )}
      </PageSection>
      {/* What people asked for from chat, for those who may review it (the server says who). */}
      {agent.canManage ? <BotAppRequestsSection botId={agent.id} /> : null}
      <PageSection title="Computer">
        <PageRows>
          <PrivateComputerRow agent={agent} />
        </PageRows>
      </PageSection>
    </>
  );
}

/** The Bot's own computer: the existing Isolated switch, in Atai's words. */
function PrivateComputerRow({ agent }: { agent: AgentProfile }) {
  const update = useMutation(updateAgentMutationOptions(queryClient));
  return (
    <IsolatedRow
      agent={agent}
      onSave={(isolated) =>
        update.mutateAsync({
          agentId: agent.id,
          input: botChange({ isolated }),
        })
      }
      words={PRIVATE_COMPUTER}
    />
  );
}

/**
 * One app's line: its mark, its name, what it is and how many of its actions are on. The Connectors
 * tab's row and the chat cards draw the same line.
 */
export function ConnectorLine({
  connector,
}: {
  connector: BotConnectorSummary;
}) {
  const counts = countsInWords(connector.counts);
  return (
    <>
      <ItemMedia variant="icon">
        <PluginLogo
          appId={connector.appId}
          logo={connector.logo}
          name={connector.title}
        />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{connector.title}</ItemTitle>
        <ItemDescription data-slot="connector-counts">
          {connector.description
            ? `${connector.description} · ${counts}`
            : counts}
        </ItemDescription>
      </ItemContent>
    </>
  );
}

function ConnectorRow({
  agentId,
  connector,
  open,
  onToggle,
}: {
  agentId: string;
  connector: BotConnectorSummary;
  open: boolean;
  onToggle: () => void;
}) {
  const panel = `connector-${connector.appId}-actions`;
  const Chevron = open ? IconChevronUp : IconChevronDown;
  return (
    <div data-connector={connector.appId}>
      <Item
        render={
          <button
            aria-controls={panel}
            aria-expanded={open}
            onClick={onToggle}
            type="button"
          />
        }
        size="sm"
      >
        <ConnectorLine connector={connector} />
        <ItemActions>
          <Chevron aria-hidden className="size-4 text-muted-foreground" />
        </ItemActions>
      </Item>
      {open ? (
        <section
          aria-label={`${connector.title} actions`}
          className="flex flex-col gap-4 pt-1 pb-4 pl-16"
          id={panel}
        >
          <ConnectorActions agentId={agentId} appId={connector.appId} />
        </section>
      ) : null}
    </div>
  );
}

/** The app's actions, read first, then write: one row each with its level. */
function ConnectorActions({
  agentId,
  appId,
}: {
  agentId: string;
  appId: string;
}) {
  const connector = useQuery(botConnectorQueryOptions(agentId, appId));
  if (connector.isPending) return null;
  if (connector.error)
    return (
      <p className="pr-4 text-destructive text-sm" role="alert">
        {loadFailure(connector.error, "Couldn't load this connector.")}
      </p>
    );
  const reads = connector.data.actions.filter(readsOnly);
  const writes = connector.data.actions.filter((action) => !readsOnly(action));
  return (
    <>
      {connector.data.actions.some((action) => !action.chosen) ? (
        <p
          className="pr-4 text-muted-foreground text-xs"
          data-slot="carried-over-note"
        >
          Actions marked "As before" do what this Bot did before Bot admin until
          you set a level.
        </p>
      ) : null}
      {reads.length > 0 ? (
        <ActionGroup
          actions={reads}
          agentId={agentId}
          connector={connector.data}
          title="Read"
        />
      ) : null}
      {writes.length > 0 ? (
        <ActionGroup
          actions={writes}
          agentId={agentId}
          connector={connector.data}
          title="Write"
        />
      ) : null}
    </>
  );
}

function ActionGroup({
  agentId,
  connector,
  actions,
  title,
}: {
  agentId: string;
  connector: BotConnector;
  actions: BotConnectorAction[];
  title: "Read" | "Write";
}) {
  /*
   * A DEVIATION FROM `Item` ROWS, ON PURPOSE: these are the lines inside one opened app, drawn as
   * Atai's design draws them (a name, its sentence and a level on one compact line). As `Item`s
   * inside `PageRows` each would be held to a full 60px row, and an app such as Gmail lists dozens.
   */
  return (
    <section aria-label={title} className="pr-4" data-group={title}>
      <h3 className="font-medium text-muted-foreground text-xs">{title}</h3>
      {actions.map((action) => (
        <Fragment key={action.action}>
          <Separator className="mx-0! mt-2" />
          <ActionRow action={action} agentId={agentId} connector={connector} />
        </Fragment>
      ))}
    </section>
  );
}

/**
 * One action: its name in words and its first sentence (never its stored name as the title), then
 * its level. Where the organization's own level is stricter, that level holds, drawn locked with why.
 * For somebody who may only read the Bot's connectors, the level is a value, not a control.
 */
function ActionRow({
  agentId,
  connector,
  action,
}: {
  agentId: string;
  connector: BotConnector;
  action: BotConnectorAction;
}) {
  const update = useMutation(
    updateBotConnectorLevelsMutationOptions(queryClient),
  );
  const { label, summary } = toolInWords(connector.appId, {
    name: action.action,
    description: action.description,
  });
  const locked = lockedBy(action);
  // The level just picked, shown while the server takes it; then the server's answer.
  const pending = update.isPending
    ? update.variables?.levels[0]?.level
    : undefined;
  const level: ActionLevel = pending
    ? levelOf(pending === "default" ? action.defaultLevel : pending)
    : levelOf(action.level);
  // Nobody set a level for this action on this Bot: it carries on as it did before Bot admin
  // (allowed where the Bot was given it, off where not), which is not its default.
  const carriedOver = !action.chosen && !pending;
  return (
    <div
      className="flex items-start gap-3 py-2"
      data-action={action.action}
      data-chosen={action.chosen ? "true" : "false"}
      data-level={locked ?? levelOf(action.effectiveLevel)}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm">{label}</span>
        {summary ? (
          <span className="text-muted-foreground text-sm">{summary}</span>
        ) : null}
        {locked ? (
          <span className="flex items-center gap-1 text-muted-foreground text-xs">
            <IconLock aria-hidden className="size-3" />
            Set by your admin for every Bot
          </span>
        ) : carriedOver ? (
          <span
            className="text-muted-foreground text-xs"
            data-slot="carried-over"
          >
            As before
          </span>
        ) : null}
        {update.error ? (
          <span className="text-destructive text-xs" role="alert">
            {failureSaid(failureOf(update.error, "Couldn't save. Try again."))}
          </span>
        ) : null}
      </div>
      <div className="shrink-0">
        {locked ? (
          <LevelBadge level={locked} locked />
        ) : connector.canChange ? (
          <LevelMenu
            disabled={update.isPending}
            level={level}
            name={label}
            resetTo={
              resettable(action) ? levelOf(action.defaultLevel) : undefined
            }
            onPick={(next) =>
              update.mutate({
                botId: agentId,
                appId: connector.appId,
                levels: [{ action: action.action, level: next }],
              })
            }
          />
        ) : (
          <LevelBadge level={level} />
        )}
      </div>
    </div>
  );
}
