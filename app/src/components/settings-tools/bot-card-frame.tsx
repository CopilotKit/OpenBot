import { useQuery } from "@tanstack/react-query";
import type { ComponentType, ReactNode } from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { Badge, type Tone } from "@/components/gallery/frame";
import { Card } from "@/components/ui/card";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { cn } from "@/lib/utils";
import type { BotRef } from "./bot-tool-results";
import type { SettingsToolCallState } from "./registry";
import { ScreenLink } from "./screen-link";
import { STATE_BADGES } from "./settings-change-card";

/**
 * The frame the Bots cards (`manage_bot`, `share_bot`) draw in: the card every settings card is, with
 * the Bot itself in the header (its avatar and name, as the Bot page's header and its Bots list show
 * it), so a person sees at once which Bot was paused, deleted or shared.
 */

/** The badge's words for each state, as one action of the tool says them. */
export type StateWords = Partial<Record<SettingsToolCallState, string>>;

const TONE = (state: SettingsToolCallState): Tone => STATE_BADGES[state].tone;
const WORDS = (state: SettingsToolCallState): string =>
  STATE_BADGES[state].label;

/**
 * The Bot a call is about before it has an answer: the Bot named in its arguments, as the person's
 * Bots list knows it, or the Bot making the call when it names none.
 */
export function useAskedBot(args: Record<string, unknown>): BotRef | null {
  const roster = useQuery(agentListQueryOptions());
  const said = typeof args.botId === "string" ? args.botId.trim() : "";
  if (!said) return null;
  const found = roster.data?.find(
    (bot) =>
      bot.id === said || bot.name.trim().toLowerCase() === said.toLowerCase(),
  );
  return found
    ? {
        id: found.id,
        name: found.name,
        avatarSeed: found.avatarSeed,
        finish: found.finish ?? null,
      }
    : null;
}

export function BotCardFrame({
  bot,
  fallbackTitle,
  heading,
  icon: Icon,
  caption,
  state,
  stateWords,
  doneTone = "positive",
  reason,
  link,
  children,
}: {
  /** The Bot it is about, once known. */
  bot: BotRef | null;
  /** The title before the Bot is known. */
  fallbackTitle: string;
  /**
   * A title that is more than words, in place of `fallbackTitle` while no Bot is known: a link to
   * what the card is about elsewhere (a repository on GitHub).
   */
  heading?: ReactNode;
  /** The action's mark, beside the Bot's name. */
  icon: ComponentType<{ className?: string }>;
  caption?: string;
  state: SettingsToolCallState;
  stateWords?: StateWords;
  /** A done that took something away reads in the caution tone, not as good news. */
  doneTone?: Tone;
  reason?: string;
  link?: { to: string; label: string };
  children?: ReactNode;
}) {
  const label = stateWords?.[state] ?? WORDS(state);
  const tone = state === "done" ? doneTone : TONE(state);
  const body = Boolean(reason || children || (link && state === "done"));
  return (
    // The app's card primitive, at the size and corner every settings card in the chat draws at.
    <Card
      aria-busy={state === "running"}
      className="my-2 w-full max-w-2xl overflow-hidden rounded-xl"
      data-settings-card
      data-slot="bot-card"
      data-state={state}
    >
      <figure className="m-0">
        <figcaption
          className={cn(
            "flex items-start gap-3 px-4 py-3",
            body && "border-border border-b",
          )}
        >
          <span className="relative shrink-0">
            {bot ? (
              <span className="flex size-8 overflow-hidden rounded-md">
                <AbstractAvatar
                  finish={bot.finish}
                  name={bot.name}
                  seed={bot.avatarSeed}
                  size={32}
                />
              </span>
            ) : (
              <span className="flex size-8 items-center justify-center rounded-md border border-border bg-background">
                <Icon aria-hidden className="size-4 text-muted-foreground" />
              </span>
            )}
            {bot ? (
              <span className="-right-1 -bottom-1 absolute flex size-4 items-center justify-center rounded-full bg-card ring-1 ring-border">
                <Icon aria-hidden className="size-2.5 text-muted-foreground" />
              </span>
            ) : null}
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <p className="truncate font-medium text-sm">
                {bot?.name ?? heading ?? fallbackTitle}
              </p>
              <Badge tone={tone}>{label}</Badge>
            </div>
            {caption ? (
              <p
                className={cn(
                  "text-muted-foreground text-xs",
                  state === "running" &&
                    "animate-pulse motion-reduce:animate-none",
                )}
              >
                {caption}
              </p>
            ) : null}
          </div>
        </figcaption>
        {body ? (
          <div className="flex flex-col gap-3 px-4 py-3">
            {reason ? (
              <p
                className={cn(
                  "text-sm",
                  state === "failed" || state === "refused"
                    ? "text-foreground"
                    : "text-muted-foreground",
                )}
                role={state === "failed" ? "alert" : "status"}
              >
                {reason}
              </p>
            ) : null}
            {children}
            {link && state === "done" ? <ScreenLink {...link} /> : null}
          </div>
        ) : null}
      </figure>
    </Card>
  );
}
