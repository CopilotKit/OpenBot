import { Link, type LinkProps, useNavigate } from "@tanstack/react-router";
import { Fragment, type ReactNode } from "react";
import { IconChevronRight } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { ManageSection } from "@/components/bot-profile/manage";
import { BotProfile } from "@/components/bot-profile/profile";
import {
  type BotSettingsRow,
  useBotSettingsRows,
} from "@/components/bot-profile/settings-rows";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import type { AgentProfile } from "@/lib/agents/queries";
import { ModelRow } from "./model-popover";

/** One row of a group: what it is in a line, its current answer, and where it opens. */
type OverviewRow = {
  key: string;
  title: string;
  description: string;
  value: string;
  link: LinkProps;
};

/**
 * A Bot's Overview in Bot Admin: its instructions, then everything set on it in three groups, each
 * row a line saying what it is and its current answer, opening the tab or page that changes it. As
 * the prototype groups them (Behavior, Access), with Setup and Reaching you, which every Bot has
 * today, in More. Then what Overview already had for the person (what it needs from them, For you,
 * Manage), so opening a Bot here loses nothing the Bot's page had.
 *
 * Each row's answer is the Settings tab's (`useBotSettingsRows`), so the two never disagree.
 * Spend and the audit log (the prototype's Governance) arrive with spend limits and the audit
 * trail, which give them something to say.
 */
export function BotAdminOverview({ agent }: { agent: AgentProfile }) {
  const navigate = useNavigate();
  const rows = useBotSettingsRows(agent);
  const toHome = () => void navigate({ to: "/bot-admin" });
  return (
    <BotProfile
      agent={agent}
      header={false}
      lead={
        <>
          <Instructions agent={agent} />
          <Groups agent={agent} rows={rows} />
        </>
      }
      manage={
        <ManageSection
          agent={agent}
          onDeleted={toHome}
          onDuplicated={(copyId) =>
            void navigate({
              params: { botId: copyId },
              to: "/bot-admin/$botId",
            })
          }
          onHidden={toHome}
        />
      }
    />
  );
}

/**
 * What the Bot is told, its first lines, opening the field that changes it: Instructions where the
 * Bot carries them (the starter Bot), What it does on every other Bot, which is its standing
 * instruction.
 */
function Instructions({ agent }: { agent: AgentProfile }) {
  const own = typeof agent.instructions === "string";
  const text = (own ? agent.instructions : agent.roleDescription)?.trim();
  return (
    <PageSection title="Instructions">
      <PageRows>
        <Item
          render={
            <Link
              params={{
                agentId: agent.id,
                field: own ? "instructions" : "what-it-does",
              }}
              to="/bots/$agentId/setup/$field"
            />
          }
          size="sm"
        >
          <ItemContent>
            <ItemDescription className="line-clamp-3 whitespace-pre-line text-foreground">
              {text ||
                "No instructions yet. Tell this Bot what it's for and how it should work."}
            </ItemDescription>
            <ItemDescription>Applies to every conversation.</ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
      </PageRows>
    </PageSection>
  );
}

function Groups({
  agent,
  rows,
}: {
  agent: AgentProfile;
  rows: BotSettingsRow[];
}) {
  const of = (id: BotSettingsRow["id"]) => rows.find((row) => row.id === id);
  const botId = agent.id;
  const tab = (to: TabPath): LinkProps =>
    ({ to, params: { botId } }) as LinkProps;
  const page = (row: BotSettingsRow): LinkProps =>
    ({ to: row.to, params: { agentId: botId } }) as LinkProps;

  const skills = of("skills");
  const routines = of("routines");
  const memory = of("memory");
  const apps = of("apps");
  const approvals = of("approvals");
  const computer = of("computer");
  const sharing = of("sharing");
  const setup = of("setup");
  const reach = of("reach");

  const behavior: OverviewRow[] = [
    ...(skills
      ? [
          {
            key: "skills",
            title: "Skills",
            description: "What it knows how to do.",
            value: skills.summary,
            link: tab("/bot-admin/$botId/skills"),
          },
        ]
      : []),
    ...(routines
      ? [
          {
            key: "routines",
            title: "Routines & triggers",
            description: "Work it starts by itself.",
            value: routines.summary,
            link: tab("/bot-admin/$botId/routines"),
          },
        ]
      : []),
    ...(memory
      ? [
          {
            key: "memory",
            title: memory.title,
            description: "The apps it keeps records from.",
            value: memory.summary,
            link: page(memory),
          },
        ]
      : []),
  ];
  const access: OverviewRow[] = [
    ...(apps
      ? [
          {
            key: "connectors",
            title: "Connectors",
            description: "The apps it can use, and when it asks first.",
            value: [apps.summary, approvals?.summary]
              .filter(Boolean)
              .join(" · "),
            link: tab("/bot-admin/$botId/connectors"),
          },
        ]
      : []),
    ...(computer
      ? [
          {
            key: "computer",
            title: computer.title,
            description: "Where it browses and works with files.",
            value: computer.summary,
            link: page(computer),
          },
        ]
      : []),
    ...(sharing
      ? [
          {
            key: "sharing",
            title: "Sharing",
            description: "Who can use it.",
            value: sharing.summary,
            link: tab("/bot-admin/$botId/sharing"),
          },
        ]
      : []),
  ];
  const more: OverviewRow[] = [
    ...(setup
      ? [
          {
            key: "setup",
            title: setup.title,
            description: "Its name, title and what it does.",
            value: setup.summary,
            link: page(setup),
          },
        ]
      : []),
    ...(reach
      ? [
          {
            key: "reach",
            title: reach.title,
            description: "Where it can message you.",
            value: reach.summary,
            link: page(reach),
          },
        ]
      : []),
  ];

  return (
    <>
      <Group
        lead={<ModelRow agent={agent} />}
        rows={behavior}
        title="Behavior"
      />
      <Group rows={access} title="Access" />
      <Group rows={more} title="More" />
    </>
  );
}

/** The tabs of a Bot in Bot Admin that a row opens. */
type TabPath =
  | "/bot-admin/$botId/skills"
  | "/bot-admin/$botId/routines"
  | "/bot-admin/$botId/connectors"
  | "/bot-admin/$botId/sharing";

function Group({
  title,
  rows,
  lead,
}: {
  title: string;
  rows: OverviewRow[];
  lead?: ReactNode;
}) {
  if (rows.length === 0 && !lead) return null;
  return (
    <PageSection title={title}>
      <PageRows>
        {lead}
        {rows.map((row, index) => (
          <Fragment key={row.key}>
            {index > 0 || lead ? <Separator /> : null}
            <Item render={<Link {...row.link} />} size="sm">
              <ItemContent>
                <ItemTitle>{row.title}</ItemTitle>
                <ItemDescription>{row.description}</ItemDescription>
              </ItemContent>
              <ItemActions className="text-sm">
                <span className="text-right">{row.value}</span>
                <IconChevronRight className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
          </Fragment>
        ))}
      </PageRows>
    </PageSection>
  );
}
