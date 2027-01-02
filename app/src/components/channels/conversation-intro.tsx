import { useQuery } from "@tanstack/react-query";
import { BotOrb } from "@/components/agents/bot-orb";
import { Skeleton } from "@/components/ui/skeleton";
import { SHARING_TAG, useBotSharing } from "@/lib/agents/sharing";
import { shownSubtitle } from "@/lib/agents/subtitle";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";

/**
 * Room for the orb's halo inside the transcript's scroller, which cuts whatever reaches past its
 * edge. The halo (the pattern and the orb's glow) reaches 40px past the orb, and the column gives it
 * only its 16px gutter until the pane is wide enough to centre the 768px column with 24px either
 * side (52rem, with room for a scrollbar). Below that the intro steps in by the 24px it lacks.
 * Reported on 1.0.1 at the desktop's default window: the halo was cut flat at the pane's edge.
 */
// Once the heading needs the full line, the orb goes above it. Its halo has room on both sides.
const INTRO_LAYOUT =
  "flex items-center gap-5 pt-4 pb-2 @min-[20rem]:@max-[52rem]:ps-6 @max-[20rem]:flex-col @max-[20rem]:gap-3";

/**
 * The top of a conversation with one Bot: its orb, its name, what it does, and who can use it.
 *
 * Drawn from the Bot's profile, with who can use it (`useBotSharing`) shown only in the team edition.
 * It is the first thing in the transcript's scroll content and scrolls away with it.
 *
 * The empty-state pattern sits behind the orb as a halo (`.orb-pattern` in styles.css), so it follows
 * the `--empty-pattern*` tokens and a skin that turns the pattern off turns this off too.
 */
export function ConversationIntro({
  agent,
}: {
  agent: {
    id: string;
    name: string;
    title?: string | null;
    roleDescription?: string | null;
    avatarSeed?: string | null;
    finish?: string | null;
    visibility: "public" | "private";
  };
}) {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const sharing = useBotSharing(agent);
  const about = [
    agent.title && shownSubtitle(agent.title),
    agent.roleDescription,
  ]
    .filter((part): part is string => Boolean(part?.trim()))
    .join(" · ");
  return (
    <div className={INTRO_LAYOUT}>
      <div className="relative isolate grid shrink-0 place-items-center">
        <div aria-hidden className="orb-pattern" />
        <BotOrb
          finish={agent.finish}
          name={agent.name}
          seed={agent.avatarSeed || null}
          size={96}
        />
      </div>
      <div className="min-w-0 max-w-full wrap-anywhere">
        <h1 className="font-bold text-3xl tracking-tight">{agent.name}</h1>
        {/* Two lines at most: a role can run to a paragraph, and the intro introduces, it doesn't brief.
            The whole role is on the Bot's page and in the detail pane. */}
        {about ? (
          <p
            className="mt-1 line-clamp-2 max-w-[60ch] text-muted-foreground"
            title={about}
          >
            {about}
          </p>
        ) : null}
        {personal ? null : (
          <div className="mt-3 flex flex-wrap gap-2">
            {sharing ? (
              <span
                className="inline-flex h-6.5 items-center rounded-lg bg-muted px-2.5 font-semibold text-[13px] text-muted-foreground"
                data-sharing={sharing}
              >
                {SHARING_TAG[sharing]}
              </span>
            ) : sharing === undefined ? (
              // Who can use it waits for the Team Bots list: never "Private" on a published Bot.
              <Skeleton className="h-6.5 w-16 rounded-lg" />
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Where the intro will be, while the Bot it introduces is still being picked.
 *
 * A message sent from home opens a conversation before a Bot is chosen (`/start/$startId`). The
 * conversation it becomes has this intro above the message, and lands scrolled to its end, so the
 * message sits where the end of the scroll puts it. Without something in the intro's place above
 * it, the placeholder had nothing to scroll and drew the message at the top, and the message
 * dropped 48px when the conversation arrived. The same footprint as `ConversationIntro`, line for
 * line, so the conversation that replaces it moves nothing but the orb and the words coming in.
 *
 * KEPT, NOT SHOWN. It used to draw that footprint as pulsing grey shapes, under "Picking a Bot": a
 * loading bar at the top of a conversation whose message and "Thinking" were already there, which
 * made the task look slow to start (a dogfooding report). It holds the room and draws nothing; the
 * Bot's own intro comes into it once the Bot is known.
 */
export function ConversationIntroPlaceholder() {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  return (
    <div
      aria-hidden
      className={`invisible ${INTRO_LAYOUT}`}
      data-slot="conversation-intro-room"
    >
      {/* The orb's size, then the heading's line, two lines of role (as `line-clamp-2` allows) and
          the sharing tag's line, set in the intro's own type so each is exactly as tall as its line
          there (fixed heights were 3px off the role's two lines, and the message moved by that). */}
      <div className="size-[96px] shrink-0" />
      <div className="min-w-0 flex-1">
        <div className="font-bold text-3xl tracking-tight">&nbsp;</div>
        <p className="mt-1 text-muted-foreground">
          &nbsp;
          <br />
          &nbsp;
        </p>
        {personal ? null : <div className="mt-3 h-6.5" />}
      </div>
    </div>
  );
}
