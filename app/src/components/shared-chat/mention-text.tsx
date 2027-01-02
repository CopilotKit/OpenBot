import { QueryClientContext, useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useMemo,
} from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { IconUserCircle02 } from "@/components/icons";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { isUsableBot } from "@/lib/agents/usable";
import { useOpenMainChat } from "@/lib/main-chat/mutations";
import {
  type MentionTarget,
  tokenParts,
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
      <OpensBots>{children}</OpensBots>
    </MentionableContext.Provider>
  );
}

/**
 * What a Bot's chip does when clicked: opens the person's main chat with that Bot. Only a Bot the
 * reader can use opens (another person's Bot, tagged in a shared conversation, is a name to them).
 */
export const OpenBotContext = createContext<
  ((botId: string) => (() => void) | null) | null
>(null);

/**
 * Every Bot chip inside opens its Bot, as its orb in the rail does. Not where there is no page to
 * open its chat on (a transcript drawn outside the app's pages, as a fixture draws one).
 */
export function OpensBots({ children }: { children: ReactNode }) {
  const router = useRouter({ warn: false });
  const client = useContext(QueryClientContext);
  return router && client ? (
    <OpensBotsHere>{children}</OpensBotsHere>
  ) : (
    children
  );
}

function OpensBotsHere({ children }: { children: ReactNode }) {
  const openMainChat = useOpenMainChat();
  const { data: usable } = useQuery(agentListQueryOptions());
  const open = useCallback(
    (botId: string) =>
      isUsableBot(usable, botId) ? () => void openMainChat.open(botId) : null,
    [openMainChat.open, usable],
  );
  return (
    <OpenBotContext.Provider value={open}>{children}</OpenBotContext.Provider>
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
  // A Bot picked from the @ list is in the words by its id (`tokenParts`); one typed, by its name.
  const parts = tokenParts(text, mentionable);
  const openBot = useContext(OpenBotContext);
  return (
    <>
      {parts.map((part, index) => {
        if (!("target" in part)) return part.text;
        const who = part.target as Mentionable;
        // A Bot's chip opens its Bot; a person's is a name only.
        const opens = who.bot && openBot ? openBot(who.id) : null;
        const Chip = opens ? "button" : "span";
        return (
          <Chip
            // The fill, one per scheme, is mention-chip.css's; 14px is the design's own step.
            className={`mention-chip inline-flex max-w-full items-center gap-[5px] rounded-full py-[3px] ps-1 pe-[9px] align-[-3px] text-14 leading-[18px] tracking-[-0.014em] text-foreground min-h-6${opens ? " cursor-pointer focus-visible:outline-2 focus-visible:outline-ring" : ""}`}
            data-mention={who.id}
            data-slot="mention-chip"
            // Keyed by place: the same name can be mentioned twice.
            // biome-ignore lint/suspicious/noArrayIndexKey: parts never reorder.
            key={index}
            {...(opens
              ? {
                  "aria-label": `Open ${who.name}`,
                  onClick: opens,
                  type: "button" as const,
                }
              : {})}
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
          </Chip>
        );
      })}
    </>
  );
}
