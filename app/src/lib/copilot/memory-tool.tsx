import { useRenderTool } from "@copilotkit/react-core/v2";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { z } from "zod";
import { GalleryFrame } from "@/components/gallery/frame";
import { IconBrain, IconCheck } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { agentQueryOptions } from "@/lib/agents/queries";
import { failureSaid } from "@/lib/load-failure";
import {
  deleteMemoryMutationOptions,
  memoriesQueryOptions,
  updateMemoryMutationOptions,
} from "@/lib/memory";
import { queryClient } from "@/query-client";

/**
 * A Bot saving something to the person's memory: the card `remember_personal_fact` and
 * `save_observed_memory` draw.
 *
 * RENDER ONLY. The tools run on the server. A fact the person asked for in their own words is in
 * their memory at once; anything else a Bot saves waits for them, and no Bot is given it until they
 * confirm it, because its words may have come from a page or a mail they never read. This card is
 * where they confirm it, or turn it down, with one press, through the routes the Memory page uses.
 *
 * WHAT IT SHOWS IS THE MEMORY AS IT IS NOW, read from the person's memory, not from the call. So a
 * conversation opened again, on this device or another, shows what became of it: still waiting,
 * kept, or not kept.
 */
export const MEMORY_TOOLS = [
  "remember_personal_fact",
  "save_observed_memory",
] as const;

const parameters = z.object({
  content: z.string().optional(),
  sourceApp: z.string().optional(),
});

/** What the server answered the call with (server: memory/tools.ts). */
type Saved = {
  id: string;
  content: string;
  reviewState: "confirmed" | "edited" | "unreviewed" | "forgotten";
};

/**
 * The call's answer, which may arrive as the object, as its JSON, or as that JSON encoded once
 * more, as a server-side tool's result does. Undefined for a refusal or anything else.
 */
export function savedMemoryOf(result: unknown): Saved | undefined {
  let value = result;
  for (let depth = 0; depth < 3 && typeof value === "string"; depth++) {
    try {
      value = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  if (!value || typeof value !== "object") return undefined;
  const { id, content, reviewState } = value as Record<string, unknown>;
  if (typeof id !== "string" || typeof content !== "string") return undefined;
  if (
    reviewState !== "confirmed" &&
    reviewState !== "edited" &&
    reviewState !== "unreviewed" &&
    reviewState !== "forgotten"
  )
    return undefined;
  return { id, content, reviewState };
}

/** The sentence after "Refused." in a refusal, or undefined when the call was not refused. */
function refusalOf(result: unknown): string | undefined {
  const text =
    typeof result === "string"
      ? result.startsWith('"')
        ? (() => {
            try {
              return String(JSON.parse(result));
            } catch {
              return result;
            }
          })()
        : result
      : undefined;
  return text?.startsWith("Refused.")
    ? text.slice("Refused.".length).trim()
    : undefined;
}

const render = ({
  parameters: given,
  result,
  status,
  toolCallId,
}: {
  parameters?: z.infer<typeof parameters>;
  result?: unknown;
  status: string;
  toolCallId: string;
}) => (
  <MemoryCard
    content={given?.content}
    result={result}
    running={status !== "complete" && result === undefined}
    toolCallId={toolCallId}
  />
);

export function MemoryTools() {
  useRenderTool({ name: MEMORY_TOOLS[0], parameters, render });
  useRenderTool({ name: MEMORY_TOOLS[1], parameters, render });
  return null;
}

/** One quiet line, for a call that saved nothing. */
function Said({ children }: { children: string }) {
  return (
    <p className="my-2 flex items-center gap-2 text-muted-foreground text-sm">
      <IconBrain aria-hidden className="size-4 shrink-0" />
      {children}
    </p>
  );
}

/** The fact itself, as the person will find it in Memory. */
function Fact({ children, muted }: { children: string; muted?: boolean }) {
  return (
    <p
      className={
        muted
          ? "whitespace-pre-wrap text-muted-foreground text-sm"
          : "whitespace-pre-wrap rounded-lg bg-muted/60 px-3 py-2 text-sm"
      }
    >
      {children}
    </p>
  );
}

export function MemoryCard({
  content,
  result,
  running,
  toolCallId,
}: {
  content?: string;
  result: unknown;
  running: boolean;
  toolCallId: string;
}) {
  const saved = savedMemoryOf(result);
  const memories = useQuery({
    ...memoriesQueryOptions(),
    enabled: Boolean(saved),
  });
  const memory = saved
    ? memories.data?.find((one) => one.id === saved.id)
    : undefined;
  const botId = memory?.formedByBotId ?? undefined;
  const bot = useQuery({
    ...agentQueryOptions(botId ?? ""),
    enabled: Boolean(botId),
  }).data?.name;
  const confirm = useMutation(updateMemoryMutationOptions(queryClient));
  const decline = useMutation(deleteMemoryMutationOptions(queryClient));

  if (running)
    return (
      <GalleryFrame pendingTitle>
        <Fact muted>{content ?? "Saving a memory…"}</Fact>
      </GalleryFrame>
    );
  if (!saved) {
    /*
     * The refusal's sentence is the Bot's (a validator's message, "Invalid memory arguments."), and
     * never the person's: they read what happened and what to do.
     */
    return (
      <Said>
        {refusalOf(result) !== undefined
          ? "This memory wasn't saved. Ask the Bot again if you want it kept."
          : "This memory wasn't saved."}
      </Said>
    );
  }
  if (saved.reviewState === "forgotten")
    return <Said>You forgot this before, so it wasn't saved again.</Said>;

  const fact = memory?.content ?? saved.content;
  const who = bot ?? "This Bot";
  const memoryLink = (
    <Link className="underline underline-offset-4" to="/memory">
      Memory
    </Link>
  );

  /*
   * Not yet known what became of it, or it couldn't be read: drawn as it was saved, with nothing to
   * press. Never "Not kept" for a memory that may well be there.
   */
  if (memories.isPending || memories.isError)
    return (
      <GalleryFrame title="Remember this?">
        <div className="flex flex-col gap-2">
          <Fact>{fact}</Fact>
          {memories.isError ? (
            <p className="text-muted-foreground text-xs" role="status">
              Couldn't load your memory. Review this in {memoryLink}.
            </p>
          ) : null}
        </div>
      </GalleryFrame>
    );

  // Gone from their memory: turned down here, or forgotten since.
  if (!memory)
    return (
      <GalleryFrame title="Not kept">
        <div className="flex flex-col gap-2">
          <Fact muted>{fact}</Fact>
          <p className="text-muted-foreground text-xs">No Bot will use this.</p>
        </div>
      </GalleryFrame>
    );

  if (memory.reviewState === "unreviewed") {
    const busy = confirm.isPending || decline.isPending;
    const error = confirm.error ?? decline.error;
    const from =
      memory.sourceApp && memory.sourceApp !== "Conversation"
        ? ` It read this in ${memory.sourceApp}.`
        : "";
    return (
      <GalleryFrame
        action={<Badge variant="warning">Needs review</Badge>}
        caption={`${who} wants to remember this about you.${from} No Bot uses it until you confirm.`}
        title="Remember this?"
      >
        <div className="flex flex-col gap-3" data-memory-review={toolCallId}>
          <Fact>{fact}</Fact>
          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(error)}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              disabled={busy}
              onClick={() => decline.mutate(memory.id)}
              size="sm"
              variant="ghost"
            >
              {decline.isPending ? "Removing…" : "Don't keep"}
            </Button>
            <Button
              disabled={busy}
              onClick={() =>
                confirm.mutate({
                  id: memory.id,
                  input: { reviewState: "confirmed" },
                })
              }
              size="sm"
            >
              <IconCheck aria-hidden data-icon="inline-start" />
              {confirm.isPending ? "Confirming…" : "Confirm"}
            </Button>
          </div>
        </div>
      </GalleryFrame>
    );
  }

  // In their memory: saved because they asked, or confirmed since.
  const askedForIt = saved.reviewState !== "unreviewed";
  return (
    <GalleryFrame
      action={<IconCheck aria-hidden className="size-4 text-success" />}
      title={askedForIt ? "Saved to your memory" : "Kept in your memory"}
    >
      <div className="flex flex-col gap-2">
        <Fact>{fact}</Fact>
        <p className="text-muted-foreground text-xs">
          {askedForIt ? "You asked for this. " : "Your Bots can use this now. "}
          Change it or forget it in {memoryLink}.
        </p>
      </div>
    </GalleryFrame>
  );
}
