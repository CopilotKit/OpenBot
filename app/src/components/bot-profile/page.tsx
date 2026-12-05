import { useNavigate } from "@tanstack/react-router";
import { ManageSection } from "@/components/bot-profile/manage";
import { BotProfile } from "@/components/bot-profile/profile";
import { BotSettingsRows } from "@/components/bot-profile/settings-rows";
import { useBot } from "@/components/bot-profile/use-bot-reads";
import { PageShell } from "@/components/layout/page-shell";
import { loadFailure } from "@/lib/load-failure";

/**
 * A Bot's own page: its profile, its settings and what can be done to it.
 *
 * No Back. It said "‹ Bots", but the page is mostly opened from the sidebar's gear or from a
 * conversation, and seldom from the roster, so it offered a page the person had never been on. Like
 * the other pages the sidebar opens, it has none: the sidebar is there to go anywhere else, and the
 * browser's own Back goes where the person was. The Bot's own pages (Memory, Setup and the rest)
 * still lead back up to it by name.
 */
export function BotProfileRoutePage({ agentId }: { agentId: string }) {
  const navigate = useNavigate();
  const agent = useBot(agentId);
  const toRoster = () => void navigate({ to: "/bots" });
  return (
    <PageShell
      // No description: the Bot's own role, under its orb just below, says what this page is about.
      title={agent.data?.name ?? "Bot"}
    >
      {agent.isPending ? null : agent.error ? (
        <p className="mt-6 text-destructive text-sm" role="alert">
          {loadFailure(
            agent.error,
            "Couldn't open this Bot. It may not be shared with you.",
          )}
        </p>
      ) : (
        <BotProfile
          agent={agent.data}
          manage={
            <ManageSection
              agent={agent.data}
              onDeleted={toRoster}
              onDuplicated={(copyId) =>
                void navigate({
                  params: { agentId: copyId },
                  to: "/bots/$agentId",
                })
              }
              onHidden={toRoster}
            />
          }
          settings={<BotSettingsRows agent={agent.data} />}
        />
      )}
    </PageShell>
  );
}
