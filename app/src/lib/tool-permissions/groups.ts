import type { AppTool } from "@/lib/api/generated/model";
import type {
  TeamToolLevel,
  TeamToolLevels,
  ToolLevel,
  ToolLevels,
} from "@/lib/approvals";
import type { ToolPermissionScope } from "./queries";

/**
 * A connector's actions by kind, each kind with one On/Off switch on the connector's page
 * (Action permissions): Off blocks every action of the kind, On puts every one back to its default.
 * Pure, so the screen and its tests share one reading.
 *
 * The kinds are the server's (`AppTool.group`, the reading Bot Admin, Read only and the chat tool's
 * `set_tool_permissions` go by): the app never works one out from an action's words. A kind it
 * doesn't know is Other changes.
 */

/** A kind of action, in the order the screen lists them: Reads first, then every kind of change. */
export type ActionGroup =
  | "read"
  | "deleting"
  | "sending"
  | "sharing"
  | "publishing"
  | "payments"
  | "credentials"
  | "security_settings"
  | "other_change";

export const ACTION_GROUPS: readonly ActionGroup[] = [
  "read",
  "deleting",
  "sending",
  "sharing",
  "publishing",
  "payments",
  "credentials",
  "security_settings",
  "other_change",
];

/** Each kind as the screen and the chat card name it (the card's `GROUP_WORDS` on the server). */
export const GROUP_TITLES: Record<ActionGroup, string> = {
  read: "Reads",
  deleting: "Deleting",
  sending: "Sending",
  sharing: "Sharing",
  publishing: "Publishing",
  payments: "Payments",
  credentials: "Sign-in details",
  security_settings: "Security settings",
  other_change: "Other changes",
};

/** The server's kind for an action. Unknown, or missing, is a change the kinds don't name. */
export function groupOf(tool: { group?: string }): ActionGroup {
  return (ACTION_GROUPS as readonly string[]).includes(tool.group ?? "")
    ? (tool.group as ActionGroup)
    : "other_change";
}

/** A level at either scope: everybody's (an admin's) or a person's own. */
export type GroupLevel = ToolLevel | TeamToolLevel;

/** Why an action can't be switched at this scope. */
export type GroupLock =
  | "read_only"
  | "group_off"
  | "admin"
  | "personal_rules_off";

/** One action's change, as review and apply take it. */
export type GroupChange = { toolName: string; level: GroupLevel };

/** What one kind's row shows, and what pressing its switch sends. */
export type GroupState = {
  group: ActionGroup;
  title: string;
  /** Every action of this kind the connector has now. */
  actions: number;
  /** The ones this scope can switch. */
  switchable: number;
  /** Of those, how many are Blocked now. */
  blocked: number;
  /** Actions held by something above this scope, and by what (the first one found). */
  held: number;
  heldBy: GroupLock | null;
  /**
   * The switch: on while any switchable action isn't blocked. With none switchable, on while any is
   * usable at all (personal rules turned off leave the admin's levels), off where they're all held
   * blocked.
   */
  on: boolean;
  /** What pressing it sends: Off blocks every switchable action, On puts each back to its default. */
  changes: GroupChange[];
  /**
   * For everybody, on a server that keeps kinds turned off (`App.organizationBlockedGroups`): the
   * switch is the kind's own setting, which covers actions the connector adds later too, and pressing
   * it sends `{ group, blocked }` rather than a level per action. Off is the kind turned off.
   */
  kind: { blocked: boolean } | null;
};

/**
 * The kinds a connector has, with what its switch shows and sends at one scope, from its whole
 * catalog and what is set now. A kind it has no action of isn't listed.
 *
 * For everybody (an admin), on a server that keeps kinds turned off, the switch is the kind's own
 * setting: Off turns the kind off, which blocks its actions and any the connector adds to it later; On
 * turns it back on, and each action's own setting applies again. On an older server: an action Read
 * only blocks can't be switched, as Read only holds it whatever its own setting says; Off is Blocked,
 * On is Members choose.
 *
 * For a person's own Bots, an action can't be switched where the server refuses to change it
 * (`lockOf` in the server's approvals/connector-permissions.ts): Read only blocks it, an admin turned
 * its kind off for everybody, or an admin blocked it for everybody; and none can while an admin has
 * personal rules turned off. Off is
 * Blocked, On is Needs approval, the level the single-action select shows for an action with nothing
 * set. Under an admin's Always ask the person can only be stricter, so On there is Always ask.
 */
export function actionGroups(input: {
  tools: readonly AppTool[];
  scope: ToolPermissionScope;
  levels: ToolLevels;
  teamLevels: TeamToolLevels;
  personalRulesOff: boolean;
  /**
   * The kinds turned off for everybody, where the server keeps them (`App.organizationBlockedGroups`):
   * on the admin's page each switch is then its kind's own setting. Absent: an older server, whose
   * switches set each action's level.
   */
  blockedGroups?: readonly string[];
}): GroupState[] {
  const { tools, scope, levels, teamLevels, personalRulesOff, blockedGroups } =
    input;
  const kinds = scope === "organization" && blockedGroups !== undefined;
  const byGroup = new Map<ActionGroup, AppTool[]>();
  for (const tool of tools) {
    const group = groupOf(tool);
    byGroup.set(group, [...(byGroup.get(group) ?? []), tool]);
  }
  return ACTION_GROUPS.flatMap((group): GroupState[] => {
    const members = byGroup.get(group);
    if (!members) return [];
    let switchable = 0;
    let blocked = 0;
    let held = 0;
    let heldBy: GroupLock | null = null;
    let heldOpen = 0;
    const off: GroupChange[] = [];
    const on: GroupChange[] = [];
    for (const tool of members) {
      const lock: GroupLock | null = tool.blockedByReadOnly
        ? "read_only"
        : scope === "organization"
          ? null
          : tool.blockedByGroup
            ? "group_off"
            : teamLevels[tool.ref] === "blocked"
              ? "admin"
              : personalRulesOff
                ? "personal_rules_off"
                : null;
      if (lock) {
        held += 1;
        heldBy ??= lock;
        // Only personal rules being off leaves an action usable while nobody here can switch it.
        if (lock === "personal_rules_off") heldOpen += 1;
        continue;
      }
      switchable += 1;
      const current: GroupLevel =
        scope === "organization"
          ? (teamLevels[tool.ref] ?? "members_choose")
          : (levels[tool.ref] ?? "needs_approval");
      const normal: GroupLevel =
        scope === "organization"
          ? "members_choose"
          : teamLevels[tool.ref] === "always_ask"
            ? "always_ask"
            : "needs_approval";
      if (current === "blocked") blocked += 1;
      else off.push({ toolName: tool.name, level: "blocked" });
      if (current !== normal) on.push({ toolName: tool.name, level: normal });
    }
    if (kinds) {
      // The kind's own setting: on unless it is turned off, whatever each action's level says.
      const kindOff = blockedGroups.includes(group);
      return [
        {
          group,
          title: GROUP_TITLES[group],
          actions: members.length,
          switchable,
          blocked,
          held,
          heldBy,
          on: !kindOff,
          changes: [],
          kind: { blocked: kindOff },
        },
      ];
    }
    const isOn = switchable > 0 ? blocked < switchable : heldOpen > 0;
    return [
      {
        group,
        title: GROUP_TITLES[group],
        actions: members.length,
        switchable,
        blocked,
        held,
        heldBy,
        on: isOn,
        changes: isOn ? off : on,
        kind: null,
      },
    ];
  });
}
