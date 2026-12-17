import type {
  BotConnector,
  BotConnectorAction,
  BotConnectorSummary,
} from "@/lib/api/generated/model";
import recorded from "./fixtures/composio-action-names.json";

/**
 * A Bot's connectors as the server answers them, built from Composio's recorded catalogues (Gmail
 * and Slack whole), so a screen or a card is drawn against every real action an app has, not two
 * made-up tools. The levels follow the contract's defaults by the action's slug; the server's own
 * rule for them is tested on the server, not here.
 */

export type Level = "allowed" | "ask" | "off";
const STRICT: Record<Level, number> = { allowed: 0, ask: 1, off: 2 };
const stricter = (a: Level, b: Level | null): Level =>
  b && STRICT[b] > STRICT[a] ? b : a;

/** The contract's defaults: deleting Off, sending Ask first, everything else Allowed. */
export function defaultOf(slug: string): Level {
  if (/DELETE|TRASH/.test(slug)) return "off";
  if (/SEND|FORWARD|REPLY/.test(slug)) return "ask";
  return "allowed";
}
const readish = (slug: string) => /_(GET|LIST|FETCH|SEARCH)_/.test(`_${slug}`);

export const GMAIL = "composio-gmail";
export const SLACK = "composio-slack";
const CATALOGUES: Record<string, { slug: string; name: string }[]> = {
  [GMAIL]: recorded.apps["composio-gmail"],
  [SLACK]: recorded.apps["composio-slack"],
};
const TITLES: Record<string, { title: string; description: string }> = {
  [GMAIL]: { title: "Gmail", description: "Email for the team" },
  [SLACK]: { title: "Slack", description: "Team chat" },
};
/** The admin closed forwarding mail for every Bot. */
export const FORWARD = "GMAIL_FORWARD_MESSAGE";

/** One server's worth of state: which apps the Bot has, and the levels chosen on it. */
export type ConnectorsState = {
  apps: string[];
  chosen: Record<string, Level>;
  /**
   * Levels carried on from before Bot admin, by ref, for actions nobody has set on this Bot: allowed
   * where the Bot was given the action, off where it wasn't. An action in neither map is at its
   * default, as on an app newly added.
   */
  before?: Record<string, Level>;
  /** Who connected a shared account, by app. */
  sharedBy?: Record<string, string>;
};

export function actionsOf(
  state: ConnectorsState,
  appId: string,
): BotConnectorAction[] {
  return (CATALOGUES[appId] ?? []).map((entry) => {
    const defaultLevel = defaultOf(entry.slug);
    const ref = `${appId}/${entry.slug}`;
    const chosen = state.chosen[ref];
    const level = chosen ?? state.before?.[ref] ?? defaultLevel;
    const organizationLevel: Level | null =
      entry.slug === FORWARD ? "off" : null;
    return {
      action: entry.slug,
      ref: `${appId}/${entry.slug}`,
      description: entry.name,
      group: readish(entry.slug) ? "read" : "write",
      level,
      defaultLevel,
      chosen: chosen !== undefined,
      organizationLevel,
      effectiveLevel: stricter(level, organizationLevel),
    };
  });
}

export function connectorOf(
  state: ConnectorsState,
  appId: string,
): BotConnector {
  const actions = actionsOf(state, appId);
  const sharedBy = state.sharedBy?.[appId];
  return {
    appId,
    title: TITLES[appId]?.title ?? appId,
    logo: null,
    description: TITLES[appId]?.description ?? "",
    account: sharedBy
      ? { mode: "shared", setUpBy: { id: "user-priya", name: sharedBy } }
      : { mode: "personal", setUpBy: null },
    counts: {
      total: actions.length,
      on: actions.filter((each) => each.effectiveLevel !== "off").length,
      askFirst: actions.filter((each) => each.effectiveLevel === "ask").length,
    },
    actions,
    canChange: true,
  };
}

export function summaryOf(
  state: ConnectorsState,
  appId: string,
): BotConnectorSummary {
  const {
    actions: _actions,
    canChange: _canChange,
    ...summary
  } = connectorOf(state, appId);
  return summary;
}
