import { useQuery } from "@tanstack/react-query";
import { BotOrb } from "@/components/agents/bot-orb";
import { ProactivityPanelProvider } from "@/components/bot-proactivity/in-panel";
import { ProactivityTab } from "@/components/bot-proactivity/proactivity-tab";
import { agentQueryOptions } from "@/lib/agents/queries";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { loadFailure } from "@/lib/load-failure";
import { useProactivityInPanelValue } from "./proactivity-pages";

/*
 * A BOT'S PROACTIVITY, in the panel: the Bot's own Proactivity tab, the same screen its page draws,
 * so there is one place each setting lives. Its rows open their pages in the panel, over it
 * (proactivity-pages.tsx), rather than today's pages.
 */
export function ProactivityView({
  botId,
  chat,
}: {
  botId: string;
  chat: string | null;
}) {
  const bot = useQuery(agentQueryOptions(botId));
  const listed = useListedBot();
  const inPanel = useProactivityInPanelValue(botId, chat);
  if (bot.error)
    return (
      <p className="plan-empty" role="alert">
        {loadFailure(
          bot.error,
          "Couldn't load this Bot. Try again in a moment.",
        )}
      </p>
    );
  if (!bot.data) return null;
  const agent = bot.data;
  // Named by the one rule: the coordinator's Bot is the checks across Bots, with no orb of its own.
  const shown = listed.shown({
    id: agent.id,
    name: agent.name,
    seed: agent.avatarSeed,
    finish: agent.finish ?? null,
  });
  return (
    <div className="plan-page plan-proactivity" data-plan-view="proactivity">
      {/* Whose proactivity it is, as the design's panel opens it (`pIdentity`): the Bot's orb and
          its name, in the title the panel's other pages use (a routine's, a goal's). */}
      <div className="plan-identity">
        <BotOrb
          finish={shown.finish}
          name={shown.name}
          seed={shown.seed}
          size={24}
        />
        <h2 className="plan-title">{shown.name}</h2>
      </div>
      <ProactivityPanelProvider value={inPanel}>
        <ProactivityTab agent={agent} />
      </ProactivityPanelProvider>
    </div>
  );
}
