import { BotOrb } from "@/components/agents/bot-orb";

/**
 * An empty shared conversation, in the new design (the design's `.groupStart`): its Bots' orbs at
 * 28px, overlapping, the first three, then what to do, in 15px muted words, centred well down the
 * view (12% of its height above and below).
 */
export function GroupStart({
  bots,
  children,
}: {
  bots: readonly {
    id: string;
    name: string;
    seed: string | null;
    /** The finish the Bot saved, so its orb is the one it has everywhere. */
    finish: string | null;
  }[];
  /** What the empty conversation says: "Use @ to ask a Bot in this group." */
  children: string;
}) {
  return (
    <div
      className="py-[12dvh] text-center text-muted-foreground"
      data-slot="group-start"
    >
      {bots.length > 0 ? (
        <span
          aria-hidden="true"
          className="isolate mb-[14px] flex items-center justify-center py-px"
          data-slot="group-start-orbs"
        >
          {bots.slice(0, 3).map((bot, index) => (
            <span
              // The page's colour round each orb, where it overlaps the one before.
              className="inline-flex rounded-full ring-2 ring-background not-first:-ms-1.5"
              key={bot.id}
              style={{ zIndex: index === 0 ? 2 : 1 }}
            >
              <BotOrb
                finish={bot.finish}
                name={bot.name}
                seed={bot.seed}
                size={28}
              />
            </span>
          ))}
        </span>
      ) : null}
      <p className="m-0 text-15">{children}</p>
    </div>
  );
}
