import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { Fragment, type ReactNode } from "react";
import { MODE_LABELS } from "@/components/approvals/ask-first-copy";
import {
  IconActivity,
  IconDeviceDesktop,
  IconLayoutGrid,
  IconMagic,
  IconModels,
  IconPlug,
  IconRepeat,
  IconShieldCheck,
  IconStickyNote,
} from "@/components/icons";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import {
  counted,
  SettingsLinkRow,
} from "@/components/settings/settings-link-row";
import { Separator } from "@/components/ui/separator";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { approvalSettingsOptions } from "@/lib/approvals";
import {
  deploymentCapabilitiesQueryOptions,
  useOffersMemory,
  useRedesignRefused,
} from "@/lib/deployment/queries";
import { memoriesQueryOptions } from "@/lib/memory";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { skillListQueryOptions } from "@/lib/skills/queries";

export const Route = createFileRoute("/_authed/settings/every-bot")({
  component: EveryBotPage,
});

/**
 * EVERY BOT, in the new design: what is set once for all of a person's Bots, each a row that opens
 * the page that already sets it, with what it holds now beside it. Then Explore Bots, to find a Bot.
 * Only the new design has this page; today's Settings lists the same pages in its sidebar.
 */
function EveryBotPage() {
  const drawn = useRedesignDrawn();
  const edition = useQuery(deploymentCapabilitiesQueryOptions()).data?.edition;
  const offersMemory = useOffersMemory();
  const memories = useQuery({
    ...memoriesQueryOptions(),
    enabled: drawn && offersMemory,
  }).data;
  const skills = useQuery({ ...skillListQueryOptions(), enabled: drawn }).data;
  const approvals = useQuery({
    ...approvalSettingsOptions(),
    enabled: drawn,
  }).data;
  const bots = useQuery({ ...agentListQueryOptions(), enabled: drawn }).data;
  const notOffered = useRedesignRefused();

  // Opened afresh, the page waits for the frame to draw rather than leaving (useRedesignRefused).
  if (notOffered) return <Navigate replace to="/settings" />;
  if (!drawn) return null;

  // Facts with no Bot of their own are the ones every Bot recalls.
  const everyBotFacts = memories?.filter(
    (memory) => memory.formedByBotId === null,
  ).length;
  // Skills nobody owns are written for every Bot.
  const everyBotSkills = skills?.filter(
    (skill) => skill.ownerUserId === null,
  ).length;
  const mode = approvals?.preferences?.effectiveMode;

  const rows: { key: string; row: ReactNode }[] = [
    {
      key: "providers",
      row: (
        <SettingsLinkRow
          icon={IconModels}
          link={{ to: "/settings/providers" }}
          title="AI providers"
        />
      ),
    },
    {
      key: "routines",
      row: (
        <SettingsLinkRow
          icon={IconRepeat}
          link={{ to: "/routines" }}
          title="Routines"
        />
      ),
    },
    ...(offersMemory
      ? [
          {
            key: "memory",
            row: (
              <SettingsLinkRow
                icon={IconStickyNote}
                link={{ to: "/memory" }}
                title="Memory"
                value={
                  everyBotFacts === undefined
                    ? undefined
                    : counted(everyBotFacts, "fact")
                }
              />
            ),
          },
        ]
      : []),
    {
      key: "skills",
      row: (
        <SettingsLinkRow
          icon={IconMagic}
          link={{ to: "/skills" }}
          title="Skills"
          value={everyBotSkills}
        />
      ),
    },
    {
      key: "connectors",
      row: (
        <SettingsLinkRow
          icon={IconPlug}
          link={{ to: "/connections" }}
          title="Connectors"
        />
      ),
    },
    {
      key: "computer",
      row: (
        <SettingsLinkRow
          icon={IconDeviceDesktop}
          link={{ to: "/settings/computer" }}
          title="Computer"
        />
      ),
    },
    {
      key: "approvals",
      row: (
        <SettingsLinkRow
          icon={IconShieldCheck}
          link={{ to: "/settings/approvals" }}
          title="Approvals"
          value={mode ? MODE_LABELS[mode] : undefined}
        />
      ),
    },
    // The personal edition's own trail; in the team edition it is an admin's (Admin → Activity).
    ...(edition === "personal"
      ? [
          {
            key: "activity",
            row: (
              <SettingsLinkRow
                icon={IconActivity}
                link={{ to: "/settings/activity" }}
                title="Activity"
              />
            ),
          },
        ]
      : []),
  ];

  return (
    <PageShell phoneTitle="Every Bot" title="Every Bot">
      <PageSection>
        <PageRows>
          {rows.map(({ key, row }, index) => (
            <Fragment key={key}>
              {index > 0 ? <Separator /> : null}
              {row}
            </Fragment>
          ))}
        </PageRows>
      </PageSection>
      <PageSection>
        <PageRows>
          <SettingsLinkRow
            icon={IconLayoutGrid}
            link={{ to: "/bots" }}
            title="Explore Bots"
            value={bots?.length}
          />
        </PageRows>
      </PageSection>
    </PageShell>
  );
}
