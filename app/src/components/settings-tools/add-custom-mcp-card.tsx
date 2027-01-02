import { useQuery } from "@tanstack/react-query";
import { AppAccessCard } from "@/components/channels/app-access-card";
import { IconPlug } from "@/components/icons";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import type { SettingsApprovalBody, SettingsToolCardProps } from "./registry";
import {
  type SettingsChange,
  SettingsChangeCard,
  type SettingsChangeRow,
  SettingsChangeRows,
  type SettingsChangeState,
} from "./settings-change-card";

/**
 * `add_custom_mcp`, drawn: the person asked a Bot to add an MCP server by its address, as
 * Connectors' Add custom MCP connector does. The card shows the server and its status on that Bot.
 *
 * FOUND IN DOGFOODING. Asked to add a custom MCP server by its address, a Bot answered that it
 * couldn't, and to do it through "Connections", which the bar on the left calls Apps. Now the Bot
 * adds it, the person approves it on a card that names the server, its address and who it reaches,
 * and the card it leaves behind shows the app with the one step left, if any: Connect for a server
 * that signs each person in, which opens its sign-in, after which the conversation carries on.
 *
 * LIVE, NEVER WHAT THE ANSWER SAID. The app's state is read for this person on the Bot when the card
 * is drawn (`AppAccessCard`, drawn inside this one), so a card scrolled back to, or drawn again after
 * a reload, says what is true now and never offers a step already taken.
 */

type Output = {
  app?: { id?: unknown; title?: unknown; url?: unknown; logo?: unknown };
  bot?: { id?: unknown; name?: unknown };
  added?: unknown;
  state?: unknown;
};

type AddedApp = {
  id: string | null;
  title: string;
  url: string;
  logo: string | null;
};

/** The badge, in the words for adding an app rather than changing a setting. */
const ADDING: Record<SettingsChangeState, string> = {
  running: "Adding",
  waiting: "Waiting for you",
  done: "Added",
  unchanged: "Already added",
  refused: "Not added",
  failed: "Didn't work",
  stopped: "Stopped",
};

/**
 * An app's name from its address, as the server names one it wasn't given: "api.sandbar.com/mcp"
 * reads "Sandbar". For the card while the call is still running, before the server has named it.
 */
export function nameFromAddress(url: string): string {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return "MCP server";
  }
  const labels = host
    .toLowerCase()
    .split(".")
    .filter((label) => label !== "");
  if (labels.length === 0 || labels.every((label) => /^\d+$/.test(label)))
    return "MCP server";
  const named = labels
    .slice(0, -1)
    .filter((label) => !/^(api|mcp|www|server|servers|app|apps)$/.test(label));
  const word = (named.at(-1) ?? labels[0] ?? "").replace(/[-_]+/g, " ").trim();
  if (!word) return "MCP server";
  return `${word.charAt(0).toUpperCase()}${word.slice(1)}`.slice(0, 60);
}

const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

/** The app the answer names, or the one the call asks for before there is an answer. */
export function addedAppOf(
  args: Record<string, unknown>,
  output: Record<string, unknown> | null,
): AddedApp {
  const app = (output as Output | null)?.app;
  if (app && typeof app.title === "string" && app.title.trim())
    return {
      id: text(app.id) || null,
      title: app.title.trim(),
      url: text(app.url) || text(args.url),
      logo: typeof app.logo === "string" && app.logo ? app.logo : null,
    };
  const url = text(args.url);
  return {
    id: null,
    title: text(args.name) || (url ? nameFromAddress(url) : "MCP server"),
    url,
    logo: null,
  };
}

/** The Bot the answer gave the app to, or nothing. */
function botOf(output: Record<string, unknown> | null) {
  const bot = (output as Output | null)?.bot;
  return bot && typeof bot.id === "string" && bot.id
    ? { id: bot.id, name: text(bot.name) }
    : null;
}

/** The server: its logo (or its initial), its name, and the address it was added at. */
function ServerLine({
  id,
  title,
  url,
  logo,
}: Omit<AddedApp, "id"> & { id?: string | null }) {
  return (
    <div className="flex items-center gap-2.5" data-app={title}>
      <div className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-background">
        <PluginLogo appId={id} logo={logo} name={title} />
      </div>
      <div className="flex min-w-0 flex-col">
        <span className="truncate font-medium text-sm">{title}</span>
        {url ? (
          <span
            className="truncate font-mono text-muted-foreground text-xs"
            data-address
            title={url}
          >
            {url}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/** The rows the server line doesn't already show: the Bot that gets it, then who it reaches. */
function approvalRows(change: SettingsChange): SettingsChange {
  const shown = new Set(["Connector", "App", "Address"]);
  const rows: SettingsChangeRow[] = (change.changes ?? []).filter(
    (row) => !shown.has(row.label),
  );
  // With no row left, nothing is listed from the before and after either: the line says it all.
  return {
    summary: change.summary,
    changes: rows,
    ...(change.affected ? { affected: change.affected } : {}),
  };
}

/**
 * The approval card's body while it waits: the server and its address, what it does for the Bot,
 * and who it reaches. The preview names the app (`change.app`), and the call names the address.
 */
export const AddCustomMcpApproval: SettingsApprovalBody = ({
  args,
  change,
}) => {
  // Older servers call the connector row App.
  const named = change.changes?.find(
    (row) => row.label === "Connector" || row.label === "App",
  )?.after;
  const url = text(args.url);
  const title =
    text(named) ||
    text(args.name) ||
    (url ? nameFromAddress(url) : "MCP server");
  const rows = approvalRows(change);
  return (
    <div className="flex flex-col gap-3" data-add-custom-mcp="approval">
      <ServerLine logo={null} title={title} url={url} />
      <p className="text-sm">{change.summary}</p>
      {(rows.changes?.length ?? 0) > 0 || rows.affected ? (
        <SettingsChangeRows change={rows} state="waiting" />
      ) : null}
    </div>
  );
};

export function AddCustomMcpCard({
  args,
  output,
  state,
  reason,
  place,
}: SettingsToolCardProps) {
  const app = addedAppOf(args, output);
  const bot = botOf(output);
  const already = (output as Output | null)?.added === false;
  const answered = (output as Output | null)?.state;
  /*
   * A refusal that sends the person to the form names it: the way there, one press away. Only for
   * somebody who can finish there what the Bot couldn't: an admin, who types a server's key on it,
   * or the one person of a personal OpenBot. FOUND IN THE LIVE RUN: a member refused because apps
   * are locked down was offered the form, whose Add custom MCP the Apps page doesn't offer him.
   */
  const role = useQuery(currentUserQueryOptions()).data?.role;
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const toForm =
    (state === "refused" || state === "failed") &&
    Boolean(reason?.includes("Add custom MCP")) &&
    (personal || isOrganizationAdmin(role));
  const link =
    state === "done" && app.id
      ? {
          to: `/connections/${encodeURIComponent(app.id)}`,
          label: "Open in Connectors",
        }
      : toForm
        ? { to: "/connections/new", label: "Open Add custom MCP connector" }
        : undefined;
  return (
    <SettingsChangeCard
      change={null}
      icon={IconPlug}
      lead={
        <ServerLine
          id={app.id}
          logo={app.logo}
          title={app.title}
          url={app.url}
        />
      }
      state={state}
      stateLabels={ADDING}
      // As the screen that does the same is titled; the server line under it names the app.
      title="Add custom MCP connector"
      {...(reason ? { reason } : {})}
      {...(link ? { link } : {})}
    >
      {state === "done" && already ? (
        <p className="text-muted-foreground text-sm">
          {app.title} was already here.
        </p>
      ) : null}
      {state === "done" && app.id && bot ? (
        <AppAccessCard
          inline
          place={place}
          prompt={{
            serverId: app.id,
            title: app.title,
            agentId: bot.id,
            reason: "access",
            blocked: answered !== "ready",
            message: "",
          }}
        />
      ) : null}
    </SettingsChangeCard>
  );
}
