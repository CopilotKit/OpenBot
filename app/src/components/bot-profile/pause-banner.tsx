import { useMutation, useQuery } from "@tanstack/react-query";
import { IconPlayerPause } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { setBotPausedMutationOptions } from "@/lib/bot-lifecycle/mutations";
import { botLifecycleQueryOptions } from "@/lib/bot-lifecycle/queries";
import { failureSaid } from "@/lib/load-failure";
import { useUsableBot } from "@/lib/agents/usable";
import { queryClient } from "@/query-client";

/**
 * A Bot's state, read only for a Bot the person can use (lib/agents/usable.ts). In a group or a
 * shared conversation a colleague's Bot is not theirs to pause or resume, and the server refuses its
 * state to them, so nothing is read and nothing is drawn.
 */
function useLifecycleIfUsable(agentId: string) {
  return useQuery({
    ...botLifecycleQueryOptions(agentId),
    enabled: useUsableBot(agentId),
  });
}

/**
 * THE NEW DESIGN'S PAUSED LINE, in the message box's notice zone (prototype `#noticeZone`): "Bot
 * paused" in the design's alert ink with Resume at the end, where the old design drew
 * {@link BotPausedBanner} under the header. Nothing while the Bot runs or its state loads.
 *
 * Resume shows the Bot running from the press; a refusal says the server's sentence under it.
 */
export function BotPausedNotice({ agentId }: { agentId: string }) {
  const lifecycle = useLifecycleIfUsable(agentId);
  const resume = useMutation(setBotPausedMutationOptions(queryClient));
  if (!lifecycle.data?.paused) return null;
  return (
    <section aria-label="Bot paused" className="pb-1">
      <div
        className="flex min-w-0 items-center gap-1.5 px-0.5 py-1.5 text-12 text-alert"
        data-slot="bot-paused-notice"
      >
        <p className="min-w-0 flex-1" role="status">
          Bot paused
        </p>
        <Button
          className="shrink-0 font-[550] text-foreground"
          disabled={resume.isPending}
          onClick={() => resume.mutate({ agentId, paused: false })}
          size="xs"
          variant="ghost"
        >
          {resume.isPending ? "Resuming…" : "Resume"}
        </Button>
      </div>
      {resume.error ? (
        <p className="px-0.5 pb-1 text-12 text-destructive" role="alert">
          {failureSaid(resume.error)}
        </p>
      ) : null}
    </section>
  );
}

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
  const lifecycle = useLifecycleIfUsable(agentId);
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
