import type { ComponentType } from "react";
import { Badge } from "@/components/gallery/frame";
import {
  IconCpu,
  IconHierarchy2,
  IconListDetails,
  IconLock,
  IconPencil,
  IconTrash,
  IconUsers,
  IconWorld,
} from "@/components/icons";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import { CardLabel, CardRows, ChangeRows } from "./admin-card-parts";
import {
  type AgentView,
  type ManageAgentsAction,
  type ManageAgentsResult,
  manageAgentsActionOf,
  manageAgentsResultOf,
  orderedNamesOf,
} from "./agents-tool-results";
import { BotCardFrame, type StateWords, useAskedBot } from "./bot-card-frame";
import { changeLinesOf } from "./bot-tool-results";
import { useOutcomeWords } from "./change-tense";
import { type SettingsToolCardProps, spokenName } from "./registry";
import { openScreen } from "./screen-link";
import type { SettingsChange } from "./settings-change-card";

/**
 * `manage_agents`, drawn: the agents a person's Bots work on or hand work to, and which of them a
 * Bot works with. An agent is drawn as one row (its name, what it does, who can use it), and a Bot's
 * agents as the numbered list they run in, the first marked as its default. A change is its before
 * and after; a Bot's new agents are the list before and the list after, stacked for the narrow chat
 * column. Live and after a reload, from the tool's answer alone.
 */

const ACTIONS: Record<
  ManageAgentsAction,
  {
    icon: ComponentType<{ className?: string }>;
    running: string;
    done: string;
    refused: string;
    takes?: boolean;
  }
> = {
  list: {
    icon: IconListDetails,
    running: "Reading",
    done: "Agents",
    refused: "Not read",
  },
  read: {
    icon: IconCpu,
    running: "Reading",
    done: "Agent",
    refused: "Not read",
  },
  delegation: {
    icon: IconHierarchy2,
    running: "Reading",
    done: "Its agents",
    refused: "Not read",
  },
  change: {
    icon: IconPencil,
    running: "Changing",
    done: "Changed",
    refused: "Not changed",
  },
  delete: {
    icon: IconTrash,
    running: "Removing",
    done: "Removed",
    refused: "Not removed",
    takes: true,
  },
  set_delegation: {
    icon: IconHierarchy2,
    running: "Changing",
    done: "Changed",
    refused: "Not changed",
  },
};

/** At most this many agents drawn in a list; the rest are counted. */
const SHOWN = 6;

/** An agent's mark: a tile as the app's rows draw an icon. */
function AgentTile({ struck }: { struck?: boolean }) {
  return (
    <ItemMedia variant="icon">
      <IconCpu className={cn(struck && "opacity-50")} />
    </ItemMedia>
  );
}

/** Who can use an agent, as a small badge: everyone's Bots, or its owner's alone. */
function Reach({ agent }: { agent: AgentView }) {
  const Icon = agent.visibility === "public" ? IconWorld : IconLock;
  return (
    <span className="inline-flex items-center gap-1 text-muted-foreground text-xs">
      <Icon aria-hidden className="size-3.5" />
      {agent.visibility === "public" ? "Everyone" : "Private"}
    </span>
  );
}

/** One agent, as a row: its name, what it does, and who can use it. */
function AgentRow({ agent, removed }: { agent: AgentView; removed?: boolean }) {
  const removedWords = useOutcomeWords("removed");
  return (
    <Item data-agent-id={agent.id} size="sm">
      <AgentTile struck={removed} />
      <ItemContent className="min-w-0">
        <ItemTitle
          className={cn(
            "w-auto truncate",
            removed && "text-muted-foreground line-through",
          )}
        >
          {agent.name}
        </ItemTitle>
        {agent.description ? (
          <ItemDescription className="line-clamp-2">
            {agent.description}
          </ItemDescription>
        ) : null}
      </ItemContent>
      <ItemActions>
        {removed ? (
          <Badge tone="negative">{removedWords}</Badge>
        ) : (
          <Reach agent={agent} />
        )}
      </ItemActions>
    </Item>
  );
}

function AgentList({
  agents,
  total,
}: {
  agents: readonly AgentView[];
  total: number;
}) {
  if (agents.length === 0)
    return (
      <p className="text-muted-foreground text-sm">
        No agents yet. Your Bots run on OpenBot's own.
      </p>
    );
  const shown = agents.slice(0, SHOWN);
  const more = Math.max(total, agents.length) - shown.length;
  return (
    <div className="flex flex-col gap-1.5">
      <CardRows>
        {shown.map((agent, index) => (
          <div key={agent.id}>
            {index > 0 ? <Separator /> : null}
            <AgentRow agent={agent} />
          </div>
        ))}
      </CardRows>
      {more > 0 ? (
        <p className="text-muted-foreground text-xs">
          And {more} more {more === 1 ? "agent" : "agents"}.
        </p>
      ) : null}
    </div>
  );
}

/** What one agent is, as detail rows under its row. */
function AgentDetails({ agent }: { agent: AgentView }) {
  const facts: { label: string; value: string }[] = [
    {
      label: "Runs",
      value:
        agent.kind === "openbot"
          ? "Inside OpenBot"
          : (agent.endpoint ?? "At its own address"),
    },
    {
      label: "Who can use it",
      value:
        agent.visibility === "public"
          ? "Everyone's Bots"
          : agent.mine
            ? "Only your Bots"
            : "Only its owner's Bots",
    },
    {
      label: "Bots that work with it",
      value: String(agent.botCount),
    },
  ];
  return (
    <CardRows>
      <AgentRow agent={agent} />
      {facts.map((fact) => (
        <div key={fact.label}>
          <Separator />
          <Item size="sm">
            <ItemContent className="min-w-0">
              <ItemDescription>{fact.label}</ItemDescription>
            </ItemContent>
            <ItemActions className="min-w-0">
              <span className="truncate text-sm">{fact.value}</span>
            </ItemActions>
          </Item>
        </div>
      ))}
    </CardRows>
  );
}

/**
 * A Bot's agents in the order it works with them, numbered, the first marked as its default: the one
 * it runs on, or the first it hands work to.
 */
function OrderedAgents({
  agents,
  label,
  was,
}: {
  /** Each agent once: a Bot's list never names one twice (the server refuses that). */
  agents: readonly {
    id?: string;
    name: string;
    description?: string;
    available?: boolean;
  }[];
  label: string;
  /** The list before a change: drawn muted. */
  was?: boolean;
}) {
  return (
    <div>
      <CardLabel>{label}</CardLabel>
      <CardRows className={cn(was && "opacity-70")}>
        <ol aria-label={label} className="m-0 list-none p-0">
          {agents.map((agent, index) => (
            <li key={agent.id ?? agent.name}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemMedia>
                  <span
                    aria-hidden
                    className="flex size-6 items-center justify-center rounded-md border border-border bg-background font-medium text-muted-foreground text-xs tabular-nums"
                  >
                    {index + 1}
                  </span>
                </ItemMedia>
                <ItemContent className="min-w-0">
                  <ItemTitle
                    className={cn(
                      "w-auto truncate",
                      was && "text-muted-foreground",
                    )}
                  >
                    {agent.name}
                  </ItemTitle>
                  {agent.description ? (
                    <ItemDescription className="line-clamp-1">
                      {agent.description}
                    </ItemDescription>
                  ) : null}
                </ItemContent>
                {index === 0 && !was ? (
                  <ItemActions>
                    <Badge tone="neutral">Default</Badge>
                  </ItemActions>
                ) : agent.available === false ? (
                  <ItemActions>
                    <Badge tone="caution">Can't use</Badge>
                  </ItemActions>
                ) : null}
              </Item>
            </li>
          ))}
        </ol>
      </CardRows>
    </div>
  );
}

const MODE_WORDS = {
  self: "Does the work itself, on its first agent.",
  orchestrate: "Hands work to its agents, in this order.",
} as const;

/** How a Bot works, as its caption says it: the default, as a Bot nobody set works, says so. */
const DEFAULT_MODE_WORDS = {
  self: "Default: does the work itself, on its first agent.",
  orchestrate: "Default: hands work to its agents, in this order.",
} as const;

function Done({ result }: { result: ManageAgentsResult }) {
  switch (result.action) {
    case "list":
      return (
        <AgentList
          agents={result.agents ?? []}
          total={result.total ?? result.agents?.length ?? 0}
        />
      );
    case "read":
      return result.agent ? <AgentDetails agent={result.agent} /> : null;
    case "change":
      return result.changes.length > 0 ? (
        <ChangeRows changes={result.changes} icon={IconPencil} />
      ) : null;
    case "delete":
      // Who it reached is the caption (`doneCaption`), said once.
      return result.agent ? (
        <CardRows>
          <AgentRow agent={result.agent} removed />
        </CardRows>
      ) : null;
    case "delegation":
    case "set_delegation":
      return result.delegation ? (
        <OrderedAgents
          agents={result.delegation.agents}
          label="Agents it works with"
        />
      ) : null;
  }
}

function doneCaption(result: ManageAgentsResult): string | undefined {
  switch (result.action) {
    case "list": {
      const count = result.total ?? result.agents?.length ?? 0;
      return `${count} ${count === 1 ? "agent" : "agents"} your Bots can work with.`;
    }
    case "read":
      return result.agent?.kind === "openbot"
        ? "Runs inside OpenBot."
        : "Runs at its own address.";
    /*
     * WHO IT REACHED, AS THE SERVER COUNTED IT. FOUND IN THE V4 END-TO-END RUN: a fixed "Bots that
     * handed work to it stopped." sat over the server's own "No Bot works with it." The server's
     * sentence is said once, as the caption; the fixed words only where it sent none.
     */
    case "change":
      return result.affected ?? "Bots that work with it use it as changed.";
    case "delete":
      return (
        result.affected ??
        (result.agent && result.agent.botCount === 0
          ? "No Bot worked with it."
          : "Bots that handed work to it stopped.")
      );
    case "delegation":
      return result.delegation
        ? (result.delegation.chosen ? MODE_WORDS : DEFAULT_MODE_WORDS)[
            result.delegation.mode
          ]
        : undefined;
    case "set_delegation": {
      const first = result.delegation?.agents[0]?.name;
      if (result.delegation && !result.delegation.chosen)
        return first
          ? `Back to the default. Works with ${first} first.`
          : "Back to the default.";
      return first ? `Works with ${first} first now.` : undefined;
    }
  }
}

/** What an action on one agent is called, when the call names it only by its id. */
const UNNAMED: Partial<Record<ManageAgentsAction, string>> = {
  read: "An agent",
  change: "Change an agent",
  delete: "Remove an agent",
};

/**
 * The title before the answer: the agent the call names, or what the action is about. Never the
 * agent's id: FOUND IN THE V4 END-TO-END RUN, a change withdrawn before it ran was titled
 * "bag_27803cb7a62a7f19eb8b4f29", the id the Bot called it with.
 */
function askedTitle(
  action: ManageAgentsAction | undefined,
  args: Record<string, unknown>,
): string {
  if (action === "list") return "Agents";
  if (action === "delegation" || action === "set_delegation")
    return "Your Bot's agents";
  return spokenName(args.agentId) ?? (action && UNNAMED[action]) ?? "An agent";
}

export function ManageAgentsCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const result = manageAgentsResultOf(output);
  const action = result?.action ?? manageAgentsActionOf(args.action);
  const asked = useAskedBot(args);
  const look = action ? ACTIONS[action] : undefined;
  const words: StateWords = look
    ? { running: look.running, done: look.done, refused: look.refused }
    : {};
  const aboutBot = action === "delegation" || action === "set_delegation";
  const bot = aboutBot ? (result?.delegation?.bot ?? asked) : null;
  const done = Boolean(result && state === "done");
  const link =
    done && result?.screen
      ? { to: result.screen.path, label: openScreen(result.screen.label) }
      : undefined;
  return (
    <BotCardFrame
      bot={bot}
      caption={done && result ? doneCaption(result) : undefined}
      doneTone={look?.takes ? "caution" : "positive"}
      fallbackTitle={result?.agent?.name ?? askedTitle(action, args)}
      icon={look?.icon ?? IconCpu}
      {...(link ? { link } : {})}
      {...(reason ? { reason } : {})}
      state={state}
      stateWords={words}
    >
      {done && result ? <Done result={result} /> : null}
    </BotCardFrame>
  );
}

/**
 * The approval card's body while `manage_agents` waits. Choosing a Bot's agents draws the list it
 * has now and the list it will have, stacked; removing an agent draws it struck through with who
 * stops; any other change is its before and after, row by row.
 */
export function ManageAgentsApproval({
  change,
  args,
}: {
  tool: string;
  args: Record<string, unknown>;
  change: SettingsChange;
}) {
  const action = manageAgentsActionOf(args.action);
  const removedWords = useOutcomeWords("removed");
  const lines = changeLinesOf(change.changes);
  const affected = typeof change.affected === "string" ? change.affected : "";
  if (action === "set_delegation") {
    const agentsLine = lines.find((line) => line.label === "Agents");
    const others = lines.filter((line) => line !== agentsLine);
    const before = orderedNamesOf(agentsLine?.before ?? null);
    const after = orderedNamesOf(agentsLine?.after ?? null);
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm">{change.summary}</p>
        {before.length > 0 ? (
          <OrderedAgents
            agents={before.map((name) => ({ name }))}
            label="Now"
            was
          />
        ) : null}
        {after.length > 0 ? (
          <OrderedAgents
            agents={after.map((name) => ({ name }))}
            label="After"
          />
        ) : null}
        {others.length > 0 ? (
          <ChangeRows changes={others} icon={IconHierarchy2} />
        ) : null}
        {affected ? (
          <p className="flex items-start gap-1.5 text-muted-foreground text-xs">
            <IconUsers aria-hidden className="mt-px size-3.5 shrink-0" />
            {affected}
          </p>
        ) : null}
      </div>
    );
  }
  if (action === "delete") {
    const name = lines[0]?.before ?? "";
    return (
      <div className="flex flex-col gap-3">
        <p className="text-sm">{change.summary}</p>
        {name ? (
          <CardRows>
            <Item size="sm">
              <AgentTile struck />
              <ItemContent className="min-w-0">
                <ItemTitle className="w-auto truncate text-muted-foreground line-through">
                  {name}
                </ItemTitle>
              </ItemContent>
              <ItemActions>
                <Badge tone="negative">{removedWords}</Badge>
              </ItemActions>
            </Item>
          </CardRows>
        ) : null}
        {affected ? (
          <p className="text-muted-foreground text-xs">{affected}</p>
        ) : null}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">{change.summary}</p>
      {lines.length > 0 ? (
        <ChangeRows changes={lines} icon={IconPencil} />
      ) : null}
      {affected ? (
        <p className="text-muted-foreground text-xs">{affected}</p>
      ) : null}
    </div>
  );
}
