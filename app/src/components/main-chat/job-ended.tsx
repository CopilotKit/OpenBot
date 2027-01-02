import type { ReactNode } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { useKnownBot } from "@/components/agents/known-bots";
import { ReplyBubble } from "@/components/channels/message-tools";
import { MessageContent, Message as MessageRow } from "@/components/ui/message";
import type { JobEnd } from "@/lib/tasks/queries";

/**
 * HOW A SUBTHREAD'S JOB ENDED, IN ITS SUBTHREAD: the Bot's last words there, then where the job
 * stands.
 *
 * - The last words are each line OpenBot said as the job ended (the person's Stop and how far it
 *   got, why it couldn't finish, its Bot no longer shared): notices the subthread's messages never
 *   hold, which the task serves (`Task.endings`). Drawn as the Bot's reply, as the design does: its
 *   stop puts the Bot's "Stopped at your request." into the subthread as a message. Each stays in the
 *   history at its own moment for good (`endingPlaces`): above the person's next message, or the
 *   work the job did when it carried on, or at the end when nothing has come since. A job that
 *   finished ends on its own reply, a message already there, so there is no line to add.
 * - Where it stands is the design's status strip for a subthread (`.peekMeta`, `.peekPhase`): who
 *   worked on it, and its phase at the end of the line ("Stopped", "Couldn't finish", "Done"), 12px
 *   on 18px in the muted ink, said as a status. The app's subthread has no preview panel to head, so
 *   the strip closes the subthread, under the last words, where the person reads how it came out.
 *   Only while that end is where the conversation stands (`jobEndStands`): once the person writes
 *   there again, or the job carries on, the live state shows instead, as the design's strip falls
 *   back to the subthread's state once the person takes over.
 *
 * Read from the job's state and the conversation's newest messages, live and after a reload.
 * Claude Code ends an interrupted turn the same way, with a line in the transcript itself
 * ("[Request interrupted by user]"), and the next message is a new turn.
 */
export type JobEndedView = {
  /** How the job ended, while that is where the conversation stands; null once it moved on. */
  end: JobEnd | null;
  label: string | null;
  /**
   * Each line the job ended on, with the message it sits above (null: at the end): its id, and the
   * ids of the rows it is drawn as (its tool calls), for whichever of them comes first.
   */
  endings: readonly {
    text: string;
    at: string;
    before: { id: string; rows: readonly string[] } | null;
  }[];
  botId: string;
};

/**
 * What the conversation's transcript draws for its job's ending (`ChatTranscript`'s `closing` and
 * `linesAbove`): each ending line in its place, and the strip that closes the conversation while
 * its end is where it stands and nothing runs there now.
 */
export function transcriptClosing(
  view: JobEndedView | undefined,
  busy: boolean,
): { closing?: ReactNode; linesAbove?: ReadonlyMap<string, ReactNode> } {
  if (!view) return {};
  const grouped = new Map<
    string,
    { rows: readonly string[]; lines: { text: string; at: string }[] }
  >();
  for (const ending of view.endings)
    if (ending.before !== null)
      grouped.set(ending.before.id, {
        rows: ending.before.rows,
        lines: [...(grouped.get(ending.before.id)?.lines ?? []), ending],
      });
  // One node per message, under each id its first row can carry; the transcript draws it once.
  const above = new Map<string, ReactNode>();
  for (const [id, { rows, lines }] of grouped) {
    const node = (
      <div className="flex w-full min-w-0 flex-col gap-4" key={id}>
        {lines.map((line) => (
          <EndingLine key={line.at} text={line.text} />
        ))}
      </div>
    );
    for (const row of [id, ...rows]) above.set(row, node);
  }
  const last = view.endings.filter((ending) => ending.before === null);
  const strip = !busy && view.end !== null && view.label !== null;
  return {
    ...(above.size > 0 ? { linesAbove: above } : {}),
    ...(last.length > 0 || strip
      ? {
          closing: (
            <JobEnded
              end={view.end}
              label={strip ? view.label : null}
              lines={last.map((ending) => ending.text)}
              botId={view.botId}
            />
          ),
        }
      : {}),
  };
}

/** A line the job ended on, as the Bot's reply. */
function EndingLine({ text }: { text: string }) {
  return (
    <MessageRow align="start" data-slot="job-ending">
      <MessageContent>
        <ReplyBubble contentClassName="text-(length:--text-conversation)/(--text-conversation--line-height)">
          <p
            className="whitespace-pre-wrap [overflow-wrap:anywhere]"
            dir="auto"
          >
            {text}
          </p>
        </ReplyBubble>
      </MessageContent>
    </MessageRow>
  );
}

export function JobEnded({
  end,
  label,
  lines,
  botId,
}: {
  end: JobEnd | null;
  /** The strip's state word, while the end stands; null draws no strip. */
  label: string | null;
  lines: readonly string[];
  botId: string;
}) {
  const bot = useKnownBot(botId);
  return (
    <div
      className="flex w-full min-w-0 flex-col gap-4"
      {...(label !== null && end !== null ? { "data-job-ended": end } : {})}
      data-slot="job-ended"
    >
      {lines.map((text, at) => (
        // The lines keep their order; two lines of one job never move past each other.
        // biome-ignore lint/suspicious/noArrayIndexKey: lines are drawn in a fixed order
        <EndingLine key={at} text={text} />
      ))}
      {label !== null && end !== null ? (
        <div
          className="flex min-w-0 items-center gap-2 text-muted-foreground text-xs leading-[18px] tracking-[-0.01em]"
          data-slot="job-ended-strip"
        >
          <span aria-hidden="true" className="flex shrink-0">
            <BotOrb
              finish={bot?.finish ?? null}
              name={bot?.name ?? ""}
              seed={bot?.avatarSeed ?? null}
              size={16}
            />
          </span>
          {bot?.name ? (
            <span className="min-w-0 truncate" dir="auto">
              {bot.name}
            </span>
          ) : null}
          <span
            className="ms-auto flex shrink-0 items-center gap-1.5 tabular-nums"
            data-job-ended={end}
            data-slot="job-ended-state"
            role="status"
          >
            {label}
          </span>
        </div>
      ) : null}
    </div>
  );
}
