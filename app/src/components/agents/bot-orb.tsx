import { type BotMark, botMark, type MarkShape } from "@/lib/bot-mark";
import { cn } from "@/lib/utils";

/** Each mark color as its class, written out so Tailwind finds it. */
const COLOR_CLASS: Record<BotMark["color"], string> = {
  1: "bg-chart-1",
  2: "bg-chart-2",
  3: "bg-chart-3",
  4: "bg-chart-4",
  5: "bg-chart-5",
};

/**
 * Each shape as a clip path, in percentages of the box, so one shape draws at every size. Each fills
 * most of its box, so no shape reads as smaller than another beside it.
 */
const SHAPE_CLIP: Record<MarkShape, string> = {
  circle: "circle(50% at 50% 50%)",
  square: "inset(6% round 24%)",
  triangle: "polygon(50% 4%, 98% 92%, 2% 92%)",
  diamond: "polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%)",
  hexagon: "polygon(25% 4%, 75% 4%, 100% 50%, 75% 96%, 25% 96%, 0% 50%)",
  star: "polygon(50% 0%, 62% 36%, 100% 37%, 69% 59%, 80% 96%, 50% 73%, 20% 96%, 31% 59%, 0% 37%, 38% 36%)",
  plus: "polygon(33% 0%, 67% 0%, 67% 33%, 100% 33%, 100% 67%, 67% 67%, 67% 100%, 33% 100%, 33% 67%, 0% 67%, 0% 33%, 33% 33%)",
  leaf: "inset(4% round 50% 8%)",
};

/**
 * A Bot drawn as its mark: one bold shape in one of the scheme's chart colors, both picked by its
 * seed (`botMark`), so renaming a Bot keeps its mark.
 *
 * The same mark at every size, so a Bot looks the same in the sidebar, at the top of its page and at
 * the top of a conversation. Drawn with CSS alone, from tokens, so it follows light and dark and a
 * customer's theme. Before, every Bot was a soft gradient orb, and at sidebar size the orbs looked
 * alike. A working Bot's mark pulses, and stands still when less motion is asked for.
 *
 * Still named for the orb it replaced: twenty-odd places draw a Bot with it.
 */
export function BotOrb({
  seed,
  name,
  size = 32,
  state = "idle",
}: {
  seed: string;
  name: string;
  size?: number;
  state?: "idle" | "working" | "waiting";
}) {
  const mark = botMark(seed);
  return (
    <span
      role="img"
      aria-label={name}
      data-color={mark.color}
      data-shape={mark.shape}
      data-slot="bot-mark"
      data-state={state}
      data-variant="mark"
      className={cn(
        "inline-block shrink-0",
        COLOR_CLASS[mark.color],
        state === "working" && "animate-pulse motion-reduce:animate-none",
      )}
      style={{ clipPath: SHAPE_CLIP[mark.shape], height: size, width: size }}
    />
  );
}
