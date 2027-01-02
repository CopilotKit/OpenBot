import { useSkippedStep } from "@/components/approvals/requests-here";
import { useNamedAnswer } from "@/lib/chief-of-staff/coordinator";
import type { CardPlace } from "@/lib/copilot/carry-on";
import { useToolPlace } from "@/lib/copilot/tool-place";
import { ROUTINES_REF_PREFIX, SETTINGS_REF_PREFIX } from "./carded-names";
import {
  ROUTINES_TOOL_PREFIX,
  routinesToolOf,
  SETTINGS_TOOL_PREFIX,
  type SettingsApprovalBody,
  type SettingsToolCard,
  settingsArgs,
  settingsResult,
  settingsToolOf,
} from "./registry";
import {
  adminSettingsApprovalBodies,
  adminSettingsToolCards,
} from "./settings-tool-cards-admin";
import {
  agentSettingsApprovalBodies,
  agentSettingsToolCards,
} from "./settings-tool-cards-agents";
import {
  authoringSettingsApprovalBodies,
  authoringSettingsToolCards,
} from "./settings-tool-cards-authoring";
import {
  botAppRequestSettingsApprovalBodies,
  botAppRequestSettingsToolCards,
} from "./settings-tool-cards-bot-app-requests";
import { botAuditSettingsToolCards } from "./settings-tool-cards-bot-audit";
import {
  botConnectorSettingsApprovalBodies,
  botConnectorSettingsToolCards,
} from "./settings-tool-cards-bot-connectors";
import {
  botDeterminedSettingsApprovalBodies,
  botDeterminedSettingsToolCards,
} from "./settings-tool-cards-bot-determined";
import {
  botFoldersSettingsApprovalBodies,
  botFoldersSettingsToolCards,
} from "./settings-tool-cards-bot-folders";
import {
  botRoutinesSettingsApprovalBodies,
  botRoutinesSettingsToolCards,
} from "./settings-tool-cards-bot-routines";
import {
  botSharingSettingsApprovalBodies,
  botSharingSettingsToolCards,
} from "./settings-tool-cards-bot-sharing";
import { botSpendSettingsToolCards } from "./settings-tool-cards-bot-spend";
import { botUsageSettingsToolCards } from "./settings-tool-cards-bot-usage";
import {
  botSettingsApprovalBodies,
  botSettingsToolCards,
} from "./settings-tool-cards-bots";
import {
  bugSettingsApprovalBodies,
  bugSettingsToolCards,
} from "./settings-tool-cards-bugs";
import {
  chiefOfStaffSettingsApprovalBodies,
  chiefOfStaffSettingsToolCards,
} from "./settings-tool-cards-chief-of-staff";
import { connectorsSettingsToolCards } from "./settings-tool-cards-connectors";
import {
  conversationSettingsApprovalBodies,
  conversationSettingsToolCards,
} from "./settings-tool-cards-conversations";
import { coreSettingsToolCards } from "./settings-tool-cards-core";
import { docsSettingsToolCards } from "./settings-tool-cards-docs";
import {
  eventWakeUpsSettingsApprovalBodies,
  eventWakeUpsSettingsToolCards,
} from "./settings-tool-cards-event-wake-ups";
import {
  githubSettingsApprovalBodies,
  githubSettingsToolCards,
} from "./settings-tool-cards-github";
import {
  governanceSettingsApprovalBodies,
  governanceSettingsToolCards,
} from "./settings-tool-cards-governance";
import {
  historySyncSettingsApprovalBodies,
  historySyncSettingsToolCards,
} from "./settings-tool-cards-history-sync";
import {
  learnedSettingsApprovalBodies,
  learnedSettingsToolCards,
} from "./settings-tool-cards-learned";
import {
  licenceSettingsApprovalBodies,
  licenceSettingsToolCards,
} from "./settings-tool-cards-licence";
import { mineSettingsToolCards } from "./settings-tool-cards-mine";
import { modelSettingsToolCards } from "./settings-tool-cards-model";
import { orgUsageSettingsToolCards } from "./settings-tool-cards-org-usage";
import {
  organizationSettingsApprovalBodies,
  organizationSettingsToolCards,
} from "./settings-tool-cards-organization";
import {
  personalSettingsApprovalBodies,
  personalSettingsToolCards,
} from "./settings-tool-cards-personal";
import {
  proactivityActivitySettingsApprovalBodies,
  proactivityActivitySettingsToolCards,
} from "./settings-tool-cards-proactivity-activity";
import {
  routinesApprovalBodies,
  routinesToolCards,
} from "./settings-tool-cards-routines";
import {
  skillsSettingsApprovalBodies,
  skillsSettingsToolCards,
} from "./settings-tool-cards-skills";
import {
  stopJobsSettingsApprovalBodies,
  stopJobsSettingsToolCards,
} from "./settings-tool-cards-stop-jobs";
import {
  supportSettingsApprovalBodies,
  supportSettingsToolCards,
} from "./settings-tool-cards-support";
import {
  tasksListSettingsApprovalBodies,
  tasksListSettingsToolCards,
} from "./settings-tool-cards-tasks-list";
import { usageSettingsToolCards } from "./settings-tool-cards-usage";

/** Every settings card, by tool name. */
const CARDS: Readonly<Record<string, SettingsToolCard>> = {
  ...coreSettingsToolCards,
  ...personalSettingsToolCards,
  ...adminSettingsToolCards,
  ...organizationSettingsToolCards,
  ...modelSettingsToolCards,
  ...skillsSettingsToolCards,
  ...learnedSettingsToolCards,
  ...docsSettingsToolCards,
  ...connectorsSettingsToolCards,
  ...botSettingsToolCards,
  ...governanceSettingsToolCards,
  ...mineSettingsToolCards,
  ...chiefOfStaffSettingsToolCards,
  ...usageSettingsToolCards,
  ...orgUsageSettingsToolCards,
  ...historySyncSettingsToolCards,
  ...bugSettingsToolCards,
  ...licenceSettingsToolCards,
  ...authoringSettingsToolCards,
  ...githubSettingsToolCards,
  ...proactivityActivitySettingsToolCards,
  ...conversationSettingsToolCards,
  ...tasksListSettingsToolCards,
  ...agentSettingsToolCards,
  ...eventWakeUpsSettingsToolCards,
  ...botRoutinesSettingsToolCards,
  ...botFoldersSettingsToolCards,
  ...botDeterminedSettingsToolCards,
  ...botSharingSettingsToolCards,
  ...botConnectorSettingsToolCards,
  ...botAppRequestSettingsToolCards,
  ...botUsageSettingsToolCards,
  ...botSpendSettingsToolCards,
  ...botAuditSettingsToolCards,
  ...supportSettingsToolCards,
  ...stopJobsSettingsToolCards,
};

/** The settings tools that ask on the approval card with a body of their own, for the test that holds each to a title. */
export function settingsToolsWithApprovalBodies(): string[] {
  return Object.keys(APPROVAL_BODIES);
}

/** Every tool's own approval body, by tool name. */
const APPROVAL_BODIES: Readonly<Record<string, SettingsApprovalBody>> = {
  ...personalSettingsApprovalBodies,
  ...adminSettingsApprovalBodies,
  ...organizationSettingsApprovalBodies,
  ...skillsSettingsApprovalBodies,
  ...learnedSettingsApprovalBodies,
  ...botSettingsApprovalBodies,
  ...governanceSettingsApprovalBodies,
  ...chiefOfStaffSettingsApprovalBodies,
  ...historySyncSettingsApprovalBodies,
  ...bugSettingsApprovalBodies,
  ...licenceSettingsApprovalBodies,
  ...authoringSettingsApprovalBodies,
  ...githubSettingsApprovalBodies,
  ...proactivityActivitySettingsApprovalBodies,
  ...conversationSettingsApprovalBodies,
  ...tasksListSettingsApprovalBodies,
  ...agentSettingsApprovalBodies,
  ...eventWakeUpsSettingsApprovalBodies,
  ...botRoutinesSettingsApprovalBodies,
  ...botFoldersSettingsApprovalBodies,
  ...botDeterminedSettingsApprovalBodies,
  ...botSharingSettingsApprovalBodies,
  ...botConnectorSettingsApprovalBodies,
  ...botAppRequestSettingsApprovalBodies,
  ...supportSettingsApprovalBodies,
  ...stopJobsSettingsApprovalBodies,
};

export { SETTINGS_REF_PREFIX };

/** One of a registry's entries by its tool's name, never an inherited key. */
function own<Value>(
  registry: Readonly<Record<string, Value>>,
  tool: string | null,
): Value | null {
  return tool && Object.hasOwn(registry, tool)
    ? (registry[tool] ?? null)
    : null;
}

/**
 * Every call that draws a card here, by the name the model calls it: each settings tool's
 * (`mcp__openbot-settings__<tool>`) and each Routines tool's (`mcp__routines__<tool>`). For the tests
 * that hold every card to a rule, so a card added later can't skip it.
 */
export function cardedToolNames(): string[] {
  return [
    ...Object.keys(CARDS).map((tool) => `${SETTINGS_TOOL_PREFIX}${tool}`),
    ...Object.keys(routinesToolCards).map(
      (tool) => `${ROUTINES_TOOL_PREFIX}${tool}`,
    ),
  ];
}

/**
 * Every settings and Routines tool drawn as a card here, by ref (`openbot-settings/add_custom_mcp`),
 * read from the cards. The run declares the same list from carded-names.ts, which loads without the
 * cards; tests/drawn-cards.test.ts holds the two to each other.
 */
export function drawnSettingsToolRefs(): string[] {
  return [
    ...Object.keys(CARDS).map((tool) => `${SETTINGS_REF_PREFIX}${tool}`),
    ...Object.keys(routinesToolCards).map(
      (tool) => `${ROUTINES_REF_PREFIX}${tool}`,
    ),
  ];
}

/**
 * The card for a call by this name, or null when it isn't a settings tool (or a Routines tool that
 * does what a Routines screen does) with one.
 */
export function settingsToolCardFor(name: string): SettingsToolCard | null {
  const settings = settingsToolOf(name);
  if (settings) return own(CARDS, settings);
  return own(routinesToolCards, routinesToolOf(name));
}

/**
 * A settings tool's own approval body, by the ref an approval names it by
 * (`openbot-settings/<tool>`, or `routines/<tool>` for a Routines tool), or null where it has none
 * and the shared rows are drawn.
 */
export function settingsApprovalBodyFor(
  toolRef: string,
): { tool: string; Body: SettingsApprovalBody } | null {
  const [prefix, bodies] = toolRef.startsWith(SETTINGS_REF_PREFIX)
    ? [SETTINGS_REF_PREFIX, APPROVAL_BODIES]
    : toolRef.startsWith(ROUTINES_REF_PREFIX)
      ? [ROUTINES_REF_PREFIX, routinesApprovalBodies]
      : [null, null];
  if (!prefix || !bodies) return null;
  const tool = toolRef.slice(prefix.length);
  const Body = own(bodies, tool);
  return Body ? { tool, Body } : null;
}

/**
 * A settings or Routines tool's own approval body, by the ref the approval names it by, or nothing.
 * For the approval card, which loads the cards only when it draws one (lazy-cards.tsx).
 */
export function OwnApprovalBody({
  toolRef,
  args,
  change,
}: {
  toolRef: string;
  args: Record<string, unknown>;
  change: Parameters<SettingsApprovalBody>[0]["change"];
}) {
  // Every Bot the change names is said by the one rule, never the server's name for the coordinator's.
  const named = useNamedAnswer();
  const own = settingsApprovalBodyFor(toolRef);
  if (!own) return null;
  const namedChange = {
    ...change,
    before: named.value(change.before),
    after: named.value(change.after),
  };
  return (
    <own.Body args={named.record(args)} change={namedChange} tool={own.tool} />
  );
}

/**
 * A skipped call's card, from its approval as it stands: the change it made, as the approval showed
 * it before and after, once it is done; why not, where it wasn't.
 */
function laterResult(
  later: NonNullable<ReturnType<typeof useSkippedStep>>,
): ReturnType<typeof settingsResult> {
  const target = later.approval?.action.target;
  const change =
    later.state === "done" && target && typeof target === "object"
      ? (target as { change?: unknown }).change
      : undefined;
  return {
    state: later.state,
    output:
      change && typeof change === "object"
        ? (change as Record<string, unknown>)
        : null,
    ...(later.reason ? { reason: later.reason } : {}),
  };
}

/**
 * One settings call, drawn by its tool's card: what the transcript draws in place of the plain tool
 * line, live as it streams and from history after a reload.
 */
export function SettingsToolCall({
  name,
  args,
  result,
  place,
}: {
  name: string;
  args?: string;
  result?: string;
  /** Where this call sits in the conversation, for a card that may carry the task on. */
  place?: CardPlace;
}) {
  // Every Bot the answer names is said by the one rule, never the server's name for the coordinator's.
  const named = useNamedAnswer();
  const inPlace = useToolPlace();
  // Skipped for the person: drawn as its approval stands now, never as the answer the Bot was given.
  const later = useSkippedStep(result, place?.toolCallId ?? inPlace?.toolCallId);
  const tool = settingsToolOf(name) ?? routinesToolOf(name);
  const Card = settingsToolCardFor(name);
  if (!tool || !Card) return null;
  const read = later ? laterResult(later) : settingsResult(result);
  const namedOutput = read.output ? named.record(read.output) : null;
  return (
    <Card
      args={named.record(settingsArgs(args))}
      output={namedOutput}
      state={read.state}
      tool={tool}
      {...(read.reason ? { reason: read.reason } : {})}
      {...(place ? { place } : {})}
    />
  );
}
