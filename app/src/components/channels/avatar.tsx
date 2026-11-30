import { useQuery } from "@tanstack/react-query";
import Avatar from "boring-avatars";
import { memo, type ReactNode } from "react";
import { useBotLook } from "@/components/agents/bot-look";
import { BotOrb } from "@/components/agents/bot-orb";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { CONVERSATION_ICON_PALETTES, type OrbColors } from "@/lib/orb-palette";
import type { ConversationIcon } from "@/lib/settings/conversation-icons";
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
 * `icon` is what the person picked for this conversation (`useConversationIcons`), and it stands for
 * the whole conversation, so it replaces a group's faces too: an emoji in their place, or the first
 * Bot's orb in the picked color (`CONVERSATION_ICON_PALETTES`). A color needs an orb to color, so
 * where Bots are faces it is ignored. Pass the object from the icons map as it is: it keeps its identity, and this stays memo.
 */
export const ChannelAvatar = memo(function ChannelAvatar({
  participantIds,
  size = 32,
  typing = false,
  icon = null,
}: {
  participantIds: string[];
  size?: number;
  typing?: boolean;
  icon?: ConversationIcon | null;
}) {
  const orbs = useBotLook() === "orb";
  const face = orbs ? orbFace : boringFace;
  const avatar =
    icon && "emoji" in icon ? (
      <EmojiFace emoji={icon.emoji} size={size} />
    ) : icon && orbs ? (
      <OrbFace
        colors={CONVERSATION_ICON_PALETTES[icon.palette]}
        id={participantIds[0]}
        size={size}
      />
    ) : participantIds.length === 1 ? (
      face(participantIds[0], size)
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
  return <Avatar className="size-full" name={id} size={size} />;
}

function orbFace(id: string, size: number) {
  return <OrbFace id={id} size={size} />;
}

/**
 * A participant that is not a listed Bot, such as a computer, is seeded by its id. Its label is the
 * Bot's name and never the id, hidden or not: whatever reads the orb's label should hear a Bot.
 */
function OrbFace({
  id,
  size,
  colors,
}: {
  id: string;
  size: number;
  colors?: OrbColors;
}) {
  const { data: bot } = useQuery({
    ...agentListQueryOptions(),
    select: (agents) => agents.find((agent) => agent.id === id),
  });
  return (
    <span aria-hidden="true" className="contents">
      <BotOrb
        name={bot?.name ?? ""}
        colors={colors}
        seed={bot?.avatarSeed ?? id}
        size={size}
      />
    </span>
  );
}

/**
 * An emoji in the orb's place, at the orb's size. Hidden like the orb: the row names the
 * conversation, and the emoji is a mark for the eye.
 *
 * Drawn as SVG text with its em box's middle (`dominant-baseline: central`) on the square's middle.
 * As HTML text it was placed by the line box, from the app font's ascent and descent and a
 * fractional half-leading that each browser rounds its own way, and in a 20px row it sat as much
 * as 1.6px high next to the title. `size-full` keeps it the avatar's size where a row sizes icons
 * (`[&_svg:not([class*='size-'])]:size-4`).
 */
function EmojiFace({ emoji, size }: { emoji: string; size: number }) {
  return (
    <svg
      aria-hidden="true"
      className="size-full shrink-0"
      data-emoji=""
      height={size}
      viewBox="0 0 100 100"
      width={size}
    >
      <text
        dominantBaseline="central"
        fill="currentColor"
        fontSize={75}
        textAnchor="middle"
        x={50}
        y={50}
      >
        {emoji}
      </text>
    </svg>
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
 * Three bouncing dots in a small badge, ringed in the sidebar's own colour so it sits on the
 * avatar as a badge rather than floating over it. The staggered negative delays start each dot at
 * a different point in the same bounce, which is what makes the three read as one wave.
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
      className={cn("size-1 rounded-full bg-primary animate-bounce", className)}
    />
  );
}
