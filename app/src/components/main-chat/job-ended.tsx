import type { ReactNode } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { useKnownBot } from "@/components/agents/known-bots";
import { ReplyBubble } from "@/components/channels/message-tools";
import { MessageContent, Message as MessageRow } from "@/components/ui/message";
import type { TaskEnding } from "@/lib/api/generated/model";
import type { JobEnd } from "@/lib/tasks/queries";

/**
 * HOW A SUBTHREAD'S JOB ENDED, AT THE END OF ITS SUBTHREAD: the Bot's last words there, then where
 * the job stands.
 *
 * - The last words are the line OpenBot said as the job ended (the person's Stop and how far it got,
 *   why it couldn't finish, its Bot no longer shared): a notice the subthread's messages never hold,
 *   which the task serves (`TaskEnding`). Drawn as the Bot's reply, as the design does: its stop
 *   puts the Bot's "Stopped at your request." into the subthread as a message. A job that finished
 *   ends on its own reply, a message already there, so there is no line to add.
 * - Where it stands is the design's status strip for a subthread (`.peekMeta`, `.peekPhase`): who
 *   worked on it, and its phase at the end of the line ("Stopped", "Couldn't finish", "Done"), 12px
 *   on 18px in the muted ink, said as a status. The app's subthread has no preview panel to head, so
 *   the strip closes the subthread, under the last words, where the person reads how it came out.
 *
 * Read from the job's state alone (`jobEnded`, `jobEndedLabel`), live and after a reload, and for a
 * job that ended before the server served its line. Claude Code ends an interrupted turn the same
 * way, with a line in the transcript itself ("[Request interrupted by user]").
 *
 * FOUND ON STAGING (1.5, build 347): a job the person stopped ended its subthread on its last step,
 * with nothing to say it had stopped or what came of it.
 */
export type JobEndedView = {
  end: JobEnd;
  label: string;
  ending: TaskEnding | null;
  botId: string;
};

/**
 * What closes a conversation's transcript (`ChatTranscript`'s `closing`): how its job ended, once it
 * has and nothing runs there now. The conversation's screen and its tests draw it through this.
 */
export function transcriptClosing(
  view: JobEndedView | undefined,
  busy: boolean,
): { closing?: ReactNode } {
  return view && !busy ? { closing: <JobEnded view={view} /> } : {};
}

export function JobEnded({ view }: { view: JobEndedView }) {
  const bot = useKnownBot(view.botId);
  return (
    <div
      className="flex w-full min-w-0 flex-col gap-4"
      data-job-ended={view.end}
      data-slot="job-ended"
    >
      {view.ending ? (
        <MessageRow align="start" data-slot="job-ending">
          <MessageContent>
            <ReplyBubble contentClassName="text-(length:--text-conversation)/(--text-conversation--line-height)">
              <p
                className="whitespace-pre-wrap [overflow-wrap:anywhere]"
                dir="auto"
              >
                {view.ending.text}
              </p>
            </ReplyBubble>
          </MessageContent>
        </MessageRow>
      ) : null}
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
          data-job-ended={view.end}
          data-slot="job-ended-state"
          role="status"
        >
          {view.label}
        </span>
      </div>
    </div>
  );
}
