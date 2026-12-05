import { useNavigate } from "@tanstack/react-router";
import { ManageSection } from "@/components/bot-profile/manage";
import { BotProfile } from "@/components/bot-profile/profile";
import { BotSettingsRows } from "@/components/bot-profile/settings-rows";
import { useBot } from "@/components/bot-profile/use-bot-reads";
import { PageShell } from "@/components/layout/page-shell";
import { useBotPageBack, useBotPageLink } from "@/lib/came-from";
import { loadFailure } from "@/lib/load-failure";

/**
 * A Bot's own page: its profile, its settings and what can be done to it. Back goes where the page
 * was opened from, by name (`lib/came-from.ts`).
 */
export function BotProfileRoutePage({ agentId }: { agentId: string }) {
  const navigate = useNavigate();
  const agent = useBot(agentId);
  const back = useBotPageBack(agentId);
  const toBotPage = useBotPageLink();
  // Deleted or hidden, it leaves for the roster, whichever way it was opened.
  const toRoster = () => void navigate({ to: "/bots" });
  return (
    <PageShell
      backButton={back}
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
              // The copy's Back comes back here, to the Bot it was copied from.
              onDuplicated={(copyId) => void navigate(toBotPage(copyId))}
              onHidden={toRoster}
            />
          }
          settings={<BotSettingsRows agent={agent.data} />}
        />
      )}
    </PageShell>
  );
}
