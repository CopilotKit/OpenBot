import { QueryClientContext, useQuery } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { IconUserCircle02 } from "@/components/icons";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  type MentionTarget,
  mentionParts,
} from "@/lib/shared-conversations/mention-parts";

/**
 * Whom the messages below can tag. None by default: every tag stays words, as where nothing says
 * who is known (a transcript drawn on its own).
 */
export const MentionableContext = createContext<readonly Mentionable[]>([]);

/**
 * Every Bot the person can use, as a message of theirs can tag it, for the transcript inside: what a
 * Bot's main chat and its subthreads draw the person's tags from, with each Bot's own orb. A group
 * passes its people and the Bots in it to `MentionText` itself (group-chat.tsx).
 */
export function BotMentionable({ children }: { children: ReactNode }) {
  // A transcript drawn with no query client (as conversation-view.tsx allows) knows no Bots.
  return useContext(QueryClientContext) ? (
    <KnownBots>{children}</KnownBots>
  ) : (
    children
  );
}

function KnownBots({ children }: { children: ReactNode }) {
  const { data: bots } = useQuery(agentListQueryOptions());
  const mentionable = useMemo(
    () =>
      (bots ?? []).map((bot) => ({
        id: bot.id,
        name: bot.name,
        bot: { seed: bot.avatarSeed ?? null, finish: bot.finish ?? null },
      })),
    [bots],
  );
  return (
    <MentionableContext.Provider value={mentionable}>
      {children}
    </MentionableContext.Provider>
  );
}

/** Someone a message can mention: a Bot, drawn with its orb, or a person, with their face. */
export type Mentionable = MentionTarget &
  (
    | { bot: { seed: string | null; finish: string | null } }
    | { bot?: undefined }
  );

/**
 * A message's words with every name it mentions drawn as the design's chip (`.tagText`): a pill of
 * the page's paper at 74% (the ink at 10% in dark), 24px tall, 3px 9px 3px 4px inside, the 16px orb
 * then the name at 545, 14px on an 18px line, set 3px below the words' line so its centre sits on
 * their cap height.
 *
 * The design chips only Bots; a person gets the same chip with the mark the design's @ list gives a
 * person (`UserCircle02`), 16px in the orb's place. It must be a mark with no text in it, as the orb
 * is: the chip's line is the bottom of its first item, so initials there would set the chip on their
 * own baseline and drop it off the words' line. The words around it are the message's own, untouched.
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
            // The fill, one per scheme, is mention-chip.css's; 14px is the design's own step.
            className="mention-chip inline-flex max-w-full items-center gap-[5px] rounded-full py-[3px] ps-1 pe-[9px] align-[-3px] text-14 leading-[18px] tracking-[-0.014em] text-foreground min-h-6"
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
              <IconUserCircle02
                aria-hidden
                className="size-4 flex-none text-muted-foreground"
                data-slot="mention-person"
              />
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
