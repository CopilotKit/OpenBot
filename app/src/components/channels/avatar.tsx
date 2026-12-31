import { useQuery } from "@tanstack/react-query";
import Avatar from "boring-avatars";
import { memo, type ReactNode } from "react";
import { useBotLook } from "@/components/agents/bot-look";
import {
  BotOrb,
  type BotOrbStartedBy,
  type BotOrbState,
} from "@/components/agents/bot-orb";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { cn } from "@/lib/utils";

/**
 * Memoized roster avatar. Row updates usually change preview/timestamp only, and
 * `use-channel-events` preserves participant id arrays for unchanged rows.
 *
 * `size-full` opts the generated SVG out of ancestor icon selectors such as
 * `[&_svg:not([class*='size-'])]:size-4`.
 *
 * `typing` overlays a working indicator at the bottom-right — three bouncing dots, so a channel
 * whose agent is mid-turn reads as busy from the roster without moving the row's layout.
 *
 * Where Bots are orbs (`useBotLook`), each is drawn from its `avatarSeed`, as `AbstractAvatar`
 * draws it, so a Bot is one color everywhere; a skin that has not opted in keeps the faces. The orbs
 * are hidden from screen readers: the row beside the avatar names the conversation, and an id read
 * aloud would name nothing.
 *
 * `waiting` bolds a lone Bot's orb (`BotOrb`'s state), for a conversation with
 * something new in it; where the avatar is not one orb (`useOneOrb`) it draws nothing, and the row
 * says it another way. `routine` draws the routine's clock inside that orb (`BotOrb`'s
 * `startedBy`), for a conversation a routine spoke in last; elsewhere it draws nothing.
 */
export const ChannelAvatar = memo(function ChannelAvatar({
  participantIds,
  size = 32,
  typing = false,
  waiting = false,
  routine = false,
}: {
  participantIds: string[];
  size?: number;
  typing?: boolean;
  waiting?: boolean;
  routine?: boolean;
}) {
  const orbs = useBotLook() === "orb";
  const face = orbs ? orbFace : boringFace;
  const avatar =
    participantIds.length === 1 ? (
      orbs ? (
        <OrbFace
          id={participantIds[0]}
          size={size}
          startedBy={routine ? "routine" : undefined}
          state={waiting ? "waiting" : "idle"}
        />
      ) : (
        boringFace(participantIds[0], size)
      )
    ) : (
      <GroupFaces
        face={face}
        layout={orbs ? ORB_PAIR : participantIds.length === 2 ? 2 : 3}
        participantIds={participantIds}
        size={size}
      />
    );

  return (
    <div className="relative flex" style={{ height: size, width: size }}>
      {avatar}
      {typing ? <TypingBadge /> : null}
    </div>
  );
});

/**
 * Whether a conversation's avatar is one Bot's orb: the one avatar that can be bolded or wear the
 * routine's clock. A group's faces are cut to fit round each other, and a face has no orb to draw on.
 */
export function useOneOrb(participantIds: readonly string[]): boolean {
  return useBotLook() === "orb" && participantIds.length === 1;
}

/** Where each face sits in a group's avatar, as fractions of its size, back to front. */
const LAYOUTS = {
  2: {
    diameter: 0.68,
    at: [
      [0, 0],
      [0.32, 0.32],
    ],
  },
  3: {
    diameter: 0.56,
    at: [
      [0.22, 0],
      [0, 0.44],
      [0.44, 0.44],
    ],
  },
} as const;

type Layout = {
  diameter: number;
  at: readonly (readonly [number, number])[];
};

/** The orbs' group: the first two Bots side by side, overlapping by a third of an orb. */
const ORB_PAIR: Layout = {
  diameter: 0.6,
  at: [
    [0, 0.2],
    [0.4, 0.2],
  ],
};

function boringFace(id: string, size: number) {
  return <BoringFace id={id} size={size} />;
}

/** A Bot's face in a skin without orbs: from its own seed, or a plain disc for a Bot not listed. */
function BoringFace({ id, size }: { id: string; size: number }) {
  const { data: seed } = useQuery({
    ...agentListQueryOptions(),
    select: (agents) => agents.find((agent) => agent.id === id)?.avatarSeed,
  });
  if (!seed)
    return <span className="block size-full rounded-full bg-muted" />;
  return <Avatar className="size-full" name={seed} size={size} />;
}

function orbFace(id: string, size: number) {
  return <OrbFace id={id} size={size} />;
}

/**
 * A participant that is not a listed Bot, such as a computer, is the neutral orb, never a colour from
 * its id (`BotOrb`). Its label is the
 * Bot's name and never the id, hidden or not: whatever reads the orb's label should hear a Bot.
 */
function OrbFace({
  id,
  size,
  state = "idle",
  startedBy,
}: {
  id: string;
  size: number;
  state?: BotOrbState;
  startedBy?: BotOrbStartedBy;
}) {
  const { data: bot } = useQuery({
    ...agentListQueryOptions(),
    select: (agents) => agents.find((agent) => agent.id === id),
  });
  return (
    <span aria-hidden="true" className="contents">
      <BotOrb
        finish={bot?.finish}
        name={bot?.name ?? ""}
        seed={bot?.avatarSeed ?? null}
        size={size}
        startedBy={startedBy}
        state={state}
      />
    </span>
  );
}

/**
 * A group's first Bots, as many as the layout places, overlapping inside the avatar's own square so
 * the row around it keeps its layout. Each face is cut out where a later one covers it, leaving a gap that reads
 * on any background — selected, hovered, or the conversation's header.
 */
function GroupFaces({
  face,
  layout: chosen,
  participantIds,
  size,
}: {
  face: (id: string, size: number) => ReactNode;
  layout: keyof typeof LAYOUTS | Layout;
  participantIds: string[];
  size: number;
}) {
  const layout: Layout = typeof chosen === "number" ? LAYOUTS[chosen] : chosen;
  const shown = participantIds.slice(0, layout.at.length);
  const diameter = Math.round(size * layout.diameter);
  const gap = Math.max(1, size * 0.05);
  const at = layout.at.map(([x, y]) => [x * size, y * size]);
  return (
    <div className="relative size-full">
      {shown.map((id, i) => {
        const cuts = at.slice(i + 1).map(([x, y]) => {
          const cx = x - at[i][0] + diameter / 2;
          const cy = y - at[i][1] + diameter / 2;
          const r = diameter / 2 + gap;
          return `radial-gradient(circle at ${cx}px ${cy}px, transparent ${r}px, #000 ${r + 0.5}px)`;
        });
        const mask = cuts.length > 0 ? cuts.join(", ") : undefined;
        return (
          <div
            // Flex, so the face fills the circle from its top: as an inline block on a line, a face
            // smaller than the line (12px, in a compact row) sat on its baseline and was cut.
            className="absolute flex overflow-hidden rounded-full"
            key={id}
            style={{
              left: at[i][0],
              top: at[i][1],
              height: diameter,
              width: diameter,
              maskImage: mask,
              WebkitMaskImage: mask,
              maskComposite: "intersect",
              WebkitMaskComposite: "source-in",
            }}
          >
            {face(id, diameter)}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Three dots in a small badge, ringed in the sidebar's own colour so it sits on the avatar as a
 * badge rather than floating over it. The staggered negative delays start each dot at a different
 * point in the same cycle (`.typing-dot` in styles.css), which is what makes the three read as one
 * wave.
 */
function TypingBadge() {
  return (
    <div className="absolute -bottom-0.5 -right-0.5 flex items-center gap-0.5 rounded-full bg-sidebar p-0.5 ring-2 ring-sidebar">
      <span className="sr-only">Working…</span>
      <Dot className="[animation-delay:-0.3s]" />
      <Dot className="[animation-delay:-0.15s]" />
      <Dot />
    </div>
  );
}

function Dot({ className }: { className?: string }) {
  return (
    <span
      className={cn("typing-dot size-1 rounded-full bg-primary", className)}
    />
  );
}
