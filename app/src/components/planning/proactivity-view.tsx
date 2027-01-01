import { useQuery } from "@tanstack/react-query";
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
  return (
    <div className="plan-page plan-proactivity" data-plan-view="proactivity">
      <ProactivityTab agent={bot.data} />
    </div>
  );
}
