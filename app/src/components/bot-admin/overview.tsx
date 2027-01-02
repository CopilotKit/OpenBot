import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { Link, type LinkProps, useNavigate } from "@tanstack/react-router";
import { Fragment, type ReactNode, useState } from "react";
import { ManageSection } from "@/components/bot-profile/manage";
import { BotProfile } from "@/components/bot-profile/profile";
import {
  type BotSettingsRow,
  useBotSettingsRows,
} from "@/components/bot-profile/settings-rows";
import { IconChevronRight } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Separator } from "@/components/ui/separator";
import type { AgentProfile } from "@/lib/agents/queries";
import { useSeesAudit } from "@/lib/bot-admin/access";
import { botLearnedQueryOptions } from "@/lib/bot-admin/learned/queries";
import {
  connectorsNote,
  connectorsValue,
  keptWords,
  routinesNote,
  routinesValue,
  sharingNote,
  skillsValue,
} from "@/lib/bot-admin/overview-words";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { useRedesign } from "@/lib/deployment/queries";
import { botAccessQueryOptions } from "@/lib/bot-access/queries";
import { whoCanUseIt } from "@/lib/bot-access/who-can-use";
import { botAuditLogQueryOptions } from "@/lib/bot-audit/queries";
import { botConnectorsQueryOptions } from "@/lib/bot-connectors/queries";
import { useBotInstructionsText } from "@/lib/bot-determined/instructions-text";
import { botDeterminedQueryOptions } from "@/lib/bot-determined/queries";
import { botRoutinesQueryOptions } from "@/lib/bot-routines/queries";
import { teamBotsQueryOptions } from "@/lib/team-bots";
import { BotSpendLimitForm, BotSpendRow } from "./bot-spend";
import { INSTRUCTIONS } from "./instructions-skills/tab";
import { ModelRow } from "./model-popover";

/**
 * One row of a group: what it is in a line, its current answer, and where it opens. `value`
 * undefined is an answer still on its way: the row draws without one rather than a guess.
 */
type OverviewRow = {
  key: string;
  title: string;
  description: string;
  value: string | undefined;
  link: LinkProps;
};

/** What a row says while its answer can't be read: never a stale or made-up value. */
const UNREAD = "Couldn't load";

/**
 * A Bot's Overview in Bot Admin: its instructions, then everything set on it in the prototype's
 * groups (Behavior, Access, Governance), each row a line saying what it is and its current answer,
 * opening the tab that changes it. Setup and Reaching you, which every Bot has today, are in More.
 * Then what Overview already had for the person (what it needs from them, For you, Manage), so
 * opening a Bot here loses nothing the Bot's page had.
 *
 * EACH ROW'S ANSWER IS ITS OWN SLICE'S. Skills count determined/ and learned/ (the Instructions &
 * skills tab's reads), Routines & triggers count what the Routines & triggers tab lists, Connectors
 * count the Connectors tab's apps and the actions that ask first, Sharing says who the Sharing tab
 * shares it with, Spend is the spend limit's own row and form, and Audit log and traces says how
 * long the audit log keeps them. So the Overview and the tab it opens never disagree.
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
 * What the Bot is told, its first lines, opening INSTRUCTIONS.md on the Instructions & skills tab,
 * as the prototype's card does. A Bot that keeps its instructions elsewhere (the Chief of Staff,
 * `supported` false) opens the field that changes them, as before.
 */
function Instructions({ agent }: { agent: AgentProfile }) {
  const { text, home } = useBotInstructionsText(agent);
  const link: LinkProps =
    home === "file"
      ? ({
          to: "/bot-admin/$botId/skills",
          params: { botId: agent.id },
          search: { file: INSTRUCTIONS },
        } as LinkProps)
      : ({
          to: "/bots/$agentId/setup/$field",
          params: {
            agentId: agent.id,
            field: home === "own" ? "instructions" : "what-it-does",
          },
        } as LinkProps);
  return (
    <PageSection title="Instructions">
      <PageRows>
        <Item data-row="instructions" render={<Link {...link} />} size="sm">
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

/** A read's answer as a row's value: the words once it's here, "Couldn't load" if it failed. */
function answer<T>(
  read: { data?: T; error: unknown },
  words: (data: T) => string,
): string | undefined {
  if (read.data !== undefined) return words(read.data);
  return read.error ? UNREAD : undefined;
}

function Groups({
  agent,
  rows,
}: {
  agent: AgentProfile;
  rows: BotSettingsRow[];
}) {
  const botId = agent.id;
  const offered = useBotAdmin();
  const auditSeen = useSeesAudit(agent);

  const determined = useQuery(botDeterminedQueryOptions(botId));
  const learned = useQuery(botLearnedQueryOptions(botId));
  const routines = useQuery(botRoutinesQueryOptions(botId));
  const connectors = useQuery(botConnectorsQueryOptions(botId));
  const access = useQuery({
    ...botAccessQueryOptions(botId),
    enabled: offered,
  });
  // Who it is published to, which its access doesn't name: the Sharing row waits for both.
  const teamBots = useQuery({ ...teamBotsQueryOptions(), enabled: offered });
  // The audit log's first page, the one its own section reads first: its retention is the row's.
  const audit = useInfiniteQuery({
    ...botAuditLogQueryOptions(botId, "all"),
    enabled: offered && auditSeen,
  });

  const of = (id: BotSettingsRow["id"]) => rows.find((row) => row.id === id);
  const tab = (to: TabPath): LinkProps =>
    ({ to, params: { botId } }) as LinkProps;
  const page = (row: BotSettingsRow): LinkProps =>
    ({ to: row.to, params: { agentId: botId } }) as LinkProps;
  const memory = of("memory");
  const computer = of("computer");
  const setup = of("setup");
  const reach = of("reach");

  const learnedCount = learned.data
    ? learned.data.global.length + learned.data.personal.length
    : null;
  const behavior: OverviewRow[] = [
    {
      key: "skills",
      title: "Skills",
      description: "What it knows how to do.",
      value: answer(determined, (folder) =>
        skillsValue(folder.skills.length, learnedCount),
      ),
      link: tab("/bot-admin/$botId/skills"),
    },
    {
      key: "routines",
      title: "Routines & triggers",
      description: routines.data
        ? routinesNote(routines.data)
        : "Work it starts by itself.",
      value: answer(routines, routinesValue),
      link: tab("/bot-admin/$botId/routines"),
    },
    ...(memory
      ? [
          {
            key: "memory",
            title: memory.title,
            description: "The connectors it keeps records from.",
            value: memory.summary,
            link: page(memory),
          },
        ]
      : []),
  ];
  const accessRows: OverviewRow[] = [
    {
      key: "connectors",
      title: "Connectors",
      description: connectors.data
        ? connectorsNote(connectors.data)
        : "The connectors it can use and when it asks first.",
      value: answer(connectors, connectorsValue),
      link: tab("/bot-admin/$botId/connectors"),
    },
    // The switch is on the Connectors tab ("Private computer for this Bot"), where the row opens.
    ...(computer
      ? [
          {
            key: "computer",
            title: "Private computer",
            description: "One per person, only for this Bot.",
            value: agent.isolated ? "On" : "Off",
            link: tab("/bot-admin/$botId/connectors"),
          },
        ]
      : []),
    {
      key: "sharing",
      title: "Sharing",
      description: access.data ? sharingNote(access.data) : "Who can use it.",
      value: teamBots.error
        ? UNREAD
        : teamBots.data &&
          answer(access, (who) =>
            whoCanUseIt(
              who,
              teamBots.data.find((bot) => bot.botId === botId),
            ),
          ),
      link: tab("/bot-admin/$botId/sharing"),
    },
  ];
  const governance: OverviewRow[] = auditSeen
    ? [
        {
          key: "audit",
          title: "Audit log and traces",
          description: "Only visible to super admins.",
          value: answer(audit, (log) =>
            keptWords(log.pages[0]?.retention.auditDays ?? null),
          ),
          link: tab("/bot-admin/$botId/activity"),
        },
      ]
    : [];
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
      <Group rows={accessRows} title="Access" />
      {offered ? (
        <Group
          lead={<SpendRow botId={botId} />}
          rows={governance}
          title="Governance"
        />
      ) : null}
      <Group rows={more} title="More" />
    </>
  );
}

/**
 * Spend this month, opening the limit's form beside it for an admin, as the Model row opens its
 * own: one amount and Save, a short choice beside the row it changes.
 */
export function SpendRow({ botId }: { botId: string }) {
  const [open, setOpen] = useState(false);
  // The new design sets a Bot's limit in Admin settings, Monthly spend: the row opens its page there.
  if (useRedesign())
    return (
      <BotSpendRow
        botId={botId}
        render={<Link params={{ botId }} to="/admin/spend/$botId" />}
      />
    );
  return (
    <Popover onOpenChange={setOpen} open={open}>
      <BotSpendRow botId={botId} render={<PopoverTrigger />} />
      <PopoverContent
        align="start"
        className="w-md max-w-(--available-width) gap-3 p-4"
      >
        <PopoverHeader>
          <PopoverTitle>Monthly spend limit</PopoverTitle>
          <PopoverDescription>
            The most this Bot may spend in a calendar month.
          </PopoverDescription>
        </PopoverHeader>
        <BotSpendLimitForm botId={botId} onDone={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}

/** The tabs of a Bot in Bot Admin that a row opens. */
type TabPath =
  | "/bot-admin/$botId/skills"
  | "/bot-admin/$botId/routines"
  | "/bot-admin/$botId/connectors"
  | "/bot-admin/$botId/sharing"
  | "/bot-admin/$botId/activity";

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
            <Item data-row={row.key} render={<Link {...row.link} />} size="sm">
              <ItemContent>
                <ItemTitle>{row.title}</ItemTitle>
                <ItemDescription data-slot="row-note">
                  {row.description}
                </ItemDescription>
              </ItemContent>
              <ItemActions className="text-sm">
                {row.value === undefined ? null : (
                  <span className="text-right" data-slot="row-value">
                    {row.value}
                  </span>
                )}
                <IconChevronRight className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
          </Fragment>
        ))}
      </PageRows>
    </PageSection>
  );
}
