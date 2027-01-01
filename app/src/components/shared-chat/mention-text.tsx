import { BotOrb } from "@/components/agents/bot-orb";
import {
  type MentionTarget,
  mentionParts,
} from "@/lib/shared-conversations/mention-parts";
import { PersonFace } from "./person-face";

/** Someone a message can mention: a Bot, drawn with its orb, or a person, with their face. */
export type Mentionable = MentionTarget &
  (
    | { bot: { seed: string | null; finish: string | null } }
    | { bot?: undefined }
  );

/**
 * A message's words with every name it mentions drawn as the design's chip (`.tagText`): a pill of
 * the page's paper at 74% (the ink at 10% in dark), 24px tall, 3px 9px 3px 4px inside, the 16px orb
 * or face then the name at 545, 14px on an 18px line, set 3px below the words' line so its centre
 * sits on their cap height. The words around it are the message's own, untouched.
 */
export function MentionText({
  text,
  mentionable,
}: {
  text: string;
  mentionable: readonly Mentionable[];
}) {
  const parts = mentionParts(text, mentionable);
  return (
    <>
      {parts.map((part, index) => {
        if (!("target" in part)) return part.text;
        const who = part.target as Mentionable;
        return (
          <span
            className="inline-flex max-w-full items-center gap-[5px] rounded-full bg-background/74 py-[3px] ps-1 pe-[9px] align-[-3px] text-[0.875rem] leading-[18px] tracking-[-0.014em] text-foreground min-h-6 dark:bg-foreground/10"
            data-mention={who.id}
            data-slot="mention-chip"
            // Keyed by place: the same name can be mentioned twice.
            // biome-ignore lint/suspicious/noArrayIndexKey: parts never reorder.
            key={index}
          >
            {who.bot ? (
              <BotOrb
                finish={who.bot.finish}
                name={who.name}
                seed={who.bot.seed}
                size={16}
              />
            ) : (
              <PersonFace className="size-4 text-[7px]" name={who.name} />
            )}
            <b className="min-w-0 truncate font-[545]" dir="auto">
              {/* A screen reader hears the @ as it was written. */}
              <span className="sr-only">@</span>
              {who.name}
            </b>
          </span>
        );
      })}
    </>
  );
}
