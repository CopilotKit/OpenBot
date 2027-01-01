import { useQuery } from "@tanstack/react-query";
import { BotOrb } from "@/components/agents/bot-orb";
import { ProactivityTab } from "@/components/bot-proactivity/proactivity-tab";
import { agentQueryOptions } from "@/lib/agents/queries";
import { loadFailure } from "@/lib/load-failure";

/*
 * A BOT'S PROACTIVITY, in the panel: the Bot's own Proactivity tab, the same screen its page draws,
 * so there is one place each setting lives.
 */
export function ProactivityView({
  botId,
}: {
  botId: string;
  chat: string | null;
}) {
  const bot = useQuery(agentQueryOptions(botId));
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
  return (
    <div className="plan-page plan-proactivity" data-plan-view="proactivity">
      {/* Whose proactivity it is, as the design's panel opens it (`pIdentity`): the Bot's orb and
          its name, in the title the panel's other pages use (a routine's, a goal's). */}
      <div className="plan-identity">
        <BotOrb
          finish={agent.finish ?? null}
          name={agent.name}
          seed={agent.avatarSeed}
          size={24}
        />
        <h2 className="plan-title">{agent.name}</h2>
      </div>
      <ProactivityTab agent={agent} />
    </div>
  );
}
