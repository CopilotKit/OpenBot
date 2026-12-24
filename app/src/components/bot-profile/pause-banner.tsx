import { useMutation, useQuery } from "@tanstack/react-query";
import { IconPlayerPause } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { setBotPausedMutationOptions } from "@/lib/bot-lifecycle/mutations";
import { botLifecycleQueryOptions } from "@/lib/bot-lifecycle/queries";
import { failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";

/**
 * "Paused, tap to resume", wherever a paused Bot is shown.
 *
 * Renders nothing while the Bot runs, or while its state is loading, so a surface can drop it in
 * above a conversation or a profile without deciding anything itself.
 *
 * Resume shows the Bot running from the press (the banner goes), and a refusal brings the banner
 * back with the server's sentence under it.
 */
export function BotPausedBanner({ agentId }: { agentId: string }) {
  const lifecycle = useQuery(botLifecycleQueryOptions(agentId));
  const resume = useMutation(setBotPausedMutationOptions(queryClient));
  if (!lifecycle.data?.paused) return null;
  return (
    <>
      <Button
        className="w-full justify-center gap-2"
        disabled={resume.isPending}
        onClick={() => resume.mutate({ agentId, paused: false })}
        variant="secondary"
      >
        <IconPlayerPause />
        {resume.isPending ? "Resuming…" : "Paused. Resume"}
      </Button>
      {resume.error ? (
        // Centred under the banner's centred words, on a Bot's page and above a conversation alike.
        <p
          className="mt-2 px-4 text-center text-destructive text-sm"
          role="alert"
        >
          {failureSaid(resume.error)}
        </p>
      ) : null}
    </>
  );
}
