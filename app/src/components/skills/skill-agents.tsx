import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { failureSaid } from "@/lib/load-failure";
import { setPluginGrantMutationOptions } from "@/lib/plugins/mutations";

/**
 * Which of your Agents carry this skill.
 *
 * WITHOUT THIS THE SKILL DOES NOTHING. A skill reaches a Bot's `/` menu only through a grant: the
 * menu is fed by the Bot's grants (listBotGrants), which return what that Bot HOLDS, and a row in
 * `plugin_grants` IS the grant — absence is the refusal. A skill nobody granted is written, listed,
 * and invisible everywhere it would actually be used.
 *
 * ONLY BOTS THIS PERSON OWNS. The server's rule is that somebody may put THEIR OWN skill on a Bot
 * THEY OWN, and neither half alone is enough — a skill one person wrote would otherwise change how a
 * shared Bot answers everybody. Offering the others here and having them refused on click would be
 * a worse answer than not offering them.
 */
export function SkillAgents({
  slug,
  grantedTo,
}: {
  slug: string;
  grantedTo: string[];
}) {
  const { data: agents } = useQuery(agentListQueryOptions());
  const mine = (agents ?? []).filter((agent) => agent.mine);
  const held = new Set(grantedTo);
  // The last press the server refused, said once below. Each Bot's button writes on its own.
  const [error, setError] = useState<Error | null>(null);

  return (
    <div className="mt-2 flex flex-col gap-2">
      {mine.length === 0 ? (
        <p className="text-muted-foreground text-xs">
          You don't have a Bot of your own yet.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap gap-2">
            {mine.map((agent) => (
              <SkillAgentButton
                agent={agent}
                key={agent.id}
                on={held.has(agent.id)}
                onPress={() => setError(null)}
                onRefused={setError}
                slug={slug}
              />
            ))}
          </div>
          <p className="text-muted-foreground text-xs">
            Bots you pick here offer <code>/{slug}</code> when you type{" "}
            <code>/</code>.
          </p>
        </>
      )}
      {error ? (
        <p className="text-destructive text-xs" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}
    </div>
  );
}

/**
 * One of your Bots, on or off for this skill, with its own write: pressing it leaves every other Bot's
 * button as it was. It shows the pressed state, dimmed, until the server answers.
 */
function SkillAgentButton({
  agent,
  slug,
  on,
  onPress,
  onRefused,
}: {
  agent: AgentProfile;
  slug: string;
  /** What the server last said. */
  on: boolean;
  onPress: () => void;
  onRefused: (error: Error) => void;
}) {
  const queryClient = useQueryClient();
  const grant = useMutation(setPluginGrantMutationOptions(queryClient));
  const shown = grant.isPending ? (grant.variables?.granted ?? on) : on;
  return (
    <Button
      disabled={grant.isPending}
      /* `on` is the current state, so a click asks for its opposite. */
      onClick={() => {
        onPress();
        grant.mutate(
          { agentId: agent.id, granted: !on, kind: "skill", ref: slug },
          { onError: onRefused },
        );
      }}
      size="sm"
      type="button"
      /*
       * The state is the fill, not a tick alone: a row of outline buttons where one
       * carries a small mark reads as a list of choices rather than as a set of
       * switches, and which are on has to survive a glance.
       */
      variant={shown ? "default" : "outline"}
    >
      {agent.name}
    </Button>
  );
}
