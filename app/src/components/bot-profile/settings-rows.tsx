import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment } from "react";
import {
  IconChevronRight,
  IconDeviceMobile,
  IconUsersGroup,
} from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import {
  countLabel,
  memorySummary,
  reachSummary,
  setupSummary,
  sharingSummary,
} from "@/lib/agents/bot-summaries";
import type { AgentProfile } from "@/lib/agents/queries";
import { useBotSharing } from "@/lib/agents/sharing";
import { approvalSettingsOptions, ruleCoversBot } from "@/lib/approvals";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { botBrowserSignInsQueryOptions } from "@/lib/bot-browser/queries";
import { hostAccessQueryOptions } from "@/lib/computers/host-access";
import { destinationsQueryOptions } from "@/lib/delivery";
import {
  deploymentCapabilitiesQueryOptions,
  useOffersBotBrowserSignIns,
  useOffersMemory,
} from "@/lib/deployment/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { memorySourcesQueryOptions } from "@/lib/memory";
import { useOrganizationAudience } from "@/lib/organizations/queries";
import { primitive, SETUP } from "@/lib/primitives";
import { responsibilitiesQueryOptions } from "@/lib/responsibilities";
import { mergeRoutines } from "@/lib/routines/merged";
import { routinesQueryOptions } from "@/lib/routines/queries";
import { teamBotsQueryOptions } from "@/lib/team-bots";
import { connectorCount } from "./access";
import { useBotPlugins } from "./use-bot-reads";

export type BotSettingsRow = {
  id:
    | "routines"
    | "memory"
    | "skills"
    | "apps"
    | "computer"
    | "approvals"
    | "setup"
    | "sharing"
    | "reach";
  to:
    | "/bots/$agentId/routines"
    | "/bots/$agentId/memory"
    | "/bots/$agentId/skills"
    | "/bots/$agentId/apps"
    | "/bots/$agentId/computer"
    | "/bots/$agentId/approvals"
    | "/bots/$agentId/setup"
    | "/bots/$agentId/sharing"
    | "/bots/$agentId/reach";
  title: string;
  icon: React.ComponentType;
  summary: string;
};

/**
 * A Bot's Settings tab: the things a Bot has, in the fixed order (`lib/primitives.ts`), then its
 * Setup, then in the team edition Sharing and Reaching you. Each row states its current answer and
 * opens the page that changes it. Proactivity is a tab of its own (`bot-tabs.tsx`), not a row.
 *
 * Both editions draw the same rows. A row shows only where it has something to set
 * (`docs/how-openbot-works.md`): Conversations and Activity are never rows, Memory only where
 * OpenBot offers it, and Computer only where this Bot has something of its own there (folders on
 * this computer inside OpenBot Desktop, its browser in the personal edition, a computer of its
 * own for someone who may list computers, or the sites the person signed its browser in to).
 */
export function BotSettingsRows({ agent }: { agent: AgentProfile }) {
  const rows = useBotSettingsRows(agent);
  return (
    // The Settings tab's one section: the tab names it, so it has no title of its own.
    <PageSection>
      <PageRows>
        {rows.map(({ to, title, summary }, index) => (
          <Fragment key={to}>
            {index > 0 ? <Separator /> : null}
            <Item
              render={<Link params={{ agentId: agent.id }} to={to} />}
              size="sm"
            >
              <ItemContent>
                <ItemTitle>{title}</ItemTitle>
                <ItemDescription>{summary}</ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
          </Fragment>
        ))}
      </PageRows>
    </PageSection>
  );
}

/**
 * The rows a Bot's settings have, each with its current answer, for the Settings tab and for Bot
 * Admin's Overview, which groups the same rows (`components/bot-admin/overview.tsx`). One list, so
 * the two never disagree on which a Bot has or what each says.
 */
export function useBotSettingsRows(agent: AgentProfile): BotSettingsRow[] {
  const me = useQuery(currentUserQueryOptions()).data;
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const memory = useOffersMemory();
  const routines = useQuery(routinesQueryOptions());
  const goals = useQuery(responsibilitiesQueryOptions());
  const sources = useQuery({ ...memorySourcesQueryOptions(), enabled: memory });
  const plugins = useBotPlugins(agent.id);
  const approvals = useQuery(approvalSettingsOptions());
  const teamBots = useQuery({ ...teamBotsQueryOptions(), enabled: !personal });
  const reach = useQuery({
    ...destinationsQueryOptions(),
    enabled: !personal,
  });
  const published = teamBots.data?.find((bot) => bot.botId === agent.id);
  const sharing = useBotSharing(agent);
  const audience = useOrganizationAudience();
  const admin = isOrganizationAdmin(me?.role);
  // Its owner and admins change it there; anyone it is published to finds its link there.
  const canShare =
    !personal && (agent.mine || admin || published !== undefined);
  /*
   * Folders on this computer: only where OpenBot Desktop runs this OpenBot, which the server says
   * (`desktop` in its folder access). FOUND IN DOGFOODING (8 Dec 2026): OpenBot Desktop connected to
   * OpenBot Cloud drew this row as "Folders on this computer, and its browser", and the page it
   * opened had no folders, because only an OpenBot that Desktop runs on the computer can reach it.
   * Connected, the row is the web's. Read once: it doesn't change while OpenBot runs.
   */
  const inDesktop = desktopShell() !== null;
  const folderAccess = useQuery({
    ...hostAccessQueryOptions(),
    enabled: inDesktop,
    refetchInterval: false,
  });
  const desktop = inDesktop && folderAccess.data?.desktop !== false;
  const ownComputer = desktop || personal || (agent.isolated && admin);
  /*
   * Anyone who may use the Bot signs its browser in to sites, and sees and signs out of them on its
   * Computer page, so the row is there for them too where the server lists sign-ins. Its summary is
   * then the count, read only where no other reason for the row already says what it holds.
   */
  const signInsOffered = useOffersBotBrowserSignIns();
  const signIns = useQuery({
    ...botBrowserSignInsQueryOptions(agent.id),
    enabled: signInsOffered && !ownComputer,
  });
  const hasComputer = ownComputer || signInsOffered;

  const row = (
    id: "routines" | "memory" | "skills" | "apps" | "computer" | "approvals",
    to: BotSettingsRow["to"],
    summary: string,
  ): BotSettingsRow => ({
    id,
    to,
    title: primitive(id).label,
    icon: primitive(id).icon,
    summary,
  });

  return [
    row(
      "routines",
      "/bots/$agentId/routines",
      /*
       * Its routines and goals, counted as the Routines list draws them. Its proactive checks are on
       * its Proactivity tab, which is everything that tells you; Routines is everything that works.
       */
      routines.data && goals.data
        ? countLabel(
            mergeRoutines({
              routines: routines.data.routines,
              goals: goals.data,
              checkIns: [],
              agentId: agent.id,
            }).length,
            "routine",
            "routines",
            "No routines",
          )
        : "",
    ),
    ...(memory
      ? [
          row(
            "memory",
            "/bots/$agentId/memory",
            sources.data
              ? memorySummary(
                  sources.data.filter((source) => source.botId === agent.id)
                    .length,
                )
              : "",
          ),
        ]
      : []),
    row(
      "skills",
      "/bots/$agentId/skills",
      plugins.data
        ? countLabel(plugins.data.skills.length, "skill", "skills", "No skills")
        : "",
    ),
    row(
      "apps",
      "/bots/$agentId/apps",
      plugins.data
        ? countLabel(
            connectorCount(plugins.data),
            "connector",
            "connectors",
            "No connectors",
          )
        : "",
    ),
    ...(hasComputer
      ? [
          row(
            "computer",
            "/bots/$agentId/computer",
            !ownComputer
              ? signIns.data
                ? countLabel(
                    signIns.data.length,
                    "site signed in",
                    "sites signed in",
                    "No sites signed in",
                  )
                : ""
              : agent.isolated
                ? agent.isolationActive
                  ? "A computer of its own"
                  : "Shares a computer for now"
                : desktop
                  ? "Folders on this computer, and its browser"
                  : "Its browser on your computer",
          ),
        ]
      : []),
    row(
      "approvals",
      "/bots/$agentId/approvals",
      approvals.data
        ? countLabel(
            approvals.data.rules.filter(
              (rule) =>
                rule.botId !== "*" && ruleCoversBot(rule.botId, agent.id),
            ).length,
            "rule",
            "rules",
            "No rules",
          )
        : "",
    ),
    {
      id: "setup",
      to: "/bots/$agentId/setup",
      title: SETUP.label,
      icon: SETUP.icon,
      summary: setupSummary(agent, personal ? "personal" : "team"),
    },
    // No Agents row: a person has Bots, and nothing called an agent.
    ...(canShare
      ? [
          {
            id: "sharing" as const,
            to: "/bots/$agentId/sharing" as const,
            title: "Sharing",
            icon: IconUsersGroup,
            summary:
              sharing &&
              teamBots.data &&
              !(agent.visibility === "public" && audience.pending)
                ? sharingSummary(
                    sharing,
                    agent.visibility === "public" && !published,
                    audience,
                  )
                : "",
          },
        ]
      : []),
    // Slack, Teams and text: the personal edition has none of them.
    ...(personal
      ? []
      : [
          {
            id: "reach" as const,
            to: "/bots/$agentId/reach" as const,
            title: "Reaching you",
            icon: IconDeviceMobile,
            summary: reach.data
              ? reachSummary(
                  reach.data
                    .filter((destination) => destination.botId === agent.id)
                    .map((destination) => destination.transport),
                )
              : "",
          },
        ]),
  ];
}
