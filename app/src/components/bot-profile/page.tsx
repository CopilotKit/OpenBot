import { useNavigate } from "@tanstack/react-router";
import { BotAdminSharingSection } from "@/components/bot-admin/sharing/bot-admin-sharing-section";
import { ManageSection } from "@/components/bot-profile/manage";
import { BotProfile } from "@/components/bot-profile/profile";
import { BotSettingsRows } from "@/components/bot-profile/settings-rows";
import { BotPage } from "./bot-tabs";

/**
 * A Bot's Overview tab: its profile, what it needs from you, what it is doing, and what can be done
 * to it. Its settings are the Settings tab, and how it watches and tells you is the Proactivity tab.
 */
export function BotProfileRoutePage({ agentId }: { agentId: string }) {
  const navigate = useNavigate();
  const toRoster = () => void navigate({ to: "/bots" });
  return (
    <BotPage agentId={agentId} tab="overview">
      {(agent) => (
        <BotProfile
          agent={agent}
          // Bot Admin's sharing, for a person it is offered to; nothing for anyone else.
          settings={<BotAdminSharingSection agent={agent} />}
          manage={
            <ManageSection
              agent={agent}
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
        />
      )}
    </BotPage>
  );
}

/** A Bot's Settings tab: the things it has, each a row stating its answer and opening its page. */
export function BotSettingsRoutePage({ agentId }: { agentId: string }) {
  return (
    <BotPage agentId={agentId} tab="settings">
      {(agent) => <BotSettingsRows agent={agent} />}
    </BotPage>
  );
}
