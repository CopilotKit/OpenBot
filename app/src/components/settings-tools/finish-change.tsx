import type { Finish, FinishPaint } from "@openbot/tokens/finishes";
import type { Rgb } from "@openbot/shared/orb";
import { BotOrbArt } from "@/components/agents/bot-orb";
import { IconArrowRight } from "@/components/icons";
import { botFinish } from "@/lib/finish";
import { cn } from "@/lib/utils";
import type { SettingsChange, SettingsChangeRow } from "./settings-change-card";

/**
 * A Bot's finish changing, drawn: the Bot's orb in the finish it had, and in the one it gets, each
 * named, for `update_my_bot`'s approval card and its card in the conversation.
 *
 * WHAT THE PERSON SEES, NOT A NAME. A finish is a colour or a metal, so the card shows it, the way
 * the Bot's own picker does, with its name under it ("Cobalt"), rather than a row of words. A Bot
 * nobody chose a finish for is drawn in its seed's (`botFinish`), as everywhere else, and says so.
 *
 * FROM THE CHANGE ITSELF. The server's preview and answer carry the finish before and after, and the
 * Bot's seed beside a finish (`before.avatarSeed`), so the card is the same live, waiting, and drawn
 * again after a reload.
 */

/** The row the server words a finish change with (personal-bot.ts `rowsOf`). */
export const FINISH_ROW = "Finish";

const hexRgb = (hex: string): Rgb => {
  const value = Number.parseInt(hex.replace("#", "").slice(0, 6), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
};

/**
 * One theme's orb of a finish, from its sphere paint: the one place this card draws a finish.
 *
 * STAND-IN UNTIL THE FINISH ORB LANDS. The orb renderer is gaining its own drawing of a named finish
 * (`FinishOrbArt` in components/agents/bot-orb.tsx: the sphere paint's light strength, and the
 * metals' lighting). Until it does, the finish's colours are drawn on today's orb; when it lands,
 * this function becomes that one call.
 */
function PaintedOrb({
  paint,
  tilt,
  size,
  className,
}: {
  paint: FinishPaint;
  tilt: number;
  size: number;
  className?: string;
}) {
  const { from, to, hot, rim, glow } = paint.sphere;
  const silk = {
    from: hexRgb(from),
    to: hexRgb(to),
    hot: hexRgb(hot),
    rim: hexRgb(rim),
    glow: hexRgb(glow),
  };
  return (
    <BotOrbArt
      className={cn("size-full", className)}
      // Today's orb reads only its colours and its turn.
      look={{ name: "periwinkle", silk, mesh: [], deep: silk.to, tilt }}
      size={size}
    />
  );
}

/** A finish as an orb, in the light paint or the dark one as the page is. */
export function FinishOrb({
  finish,
  tilt,
  size = 40,
}: {
  finish: Finish;
  tilt: number;
  size?: number;
}) {
  return (
    <span
      aria-hidden
      className="inline-block shrink-0 rounded-full"
      data-finish-orb={finish.name}
      style={{ height: size, width: size }}
    >
      <PaintedOrb
        className="dark:hidden"
        paint={finish.light}
        size={size}
        tilt={tilt}
      />
      <PaintedOrb
        className="hidden dark:block"
        paint={finish.dark}
        size={size}
        tilt={tilt}
      />
    </span>
  );
}

/** One side of the change: the orb, the finish's name, and whether it was chosen. */
function FinishFace({
  side,
  seed,
  saved,
  proposed,
}: {
  side: "before" | "after";
  seed: string;
  saved: string | null;
  proposed: boolean;
}) {
  const drawn = botFinish(seed, saved);
  const words = side === "before" ? "Before" : proposed ? "Will be" : "Now";
  return (
    <div
      aria-label={`${words}: ${drawn.finish.label}`}
      className="flex min-w-0 flex-col items-center gap-1.5 text-center"
      data-finish={drawn.finish.name}
      data-finish-face={side}
      role="img"
    >
      <FinishOrb finish={drawn.finish} tilt={drawn.tilt} />
      <span className="flex flex-col">
        <span
          className={cn(
            "font-medium text-sm",
            side === "before" && "text-muted-foreground",
          )}
        >
          {drawn.finish.label}
        </span>
        <span className="text-muted-foreground text-xs">
          {drawn.chosen ? words : `${words}, automatic`}
        </span>
      </span>
    </div>
  );
}

/** What a finish change needs to be drawn: the Bot's seed and the finish before and after. */
export type FinishChangeParts = {
  /** The Bot's seed, which draws a Bot nobody chose a finish for. Absent: no "before" is drawn. */
  seed?: string;
  /** The finish before, null when none was chosen. Absent: not known yet. */
  before?: string | null;
  after: string;
};

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object"
    ? (value as Record<string, unknown>)
    : null;

/**
 * The finish change in a change the server sent (its preview, or the answer once it ran), or the
 * finish the call asks for before there is one. Null when the change isn't about the finish.
 */
export function finishChangeOf(
  change: SettingsChange | null,
  args: Record<string, unknown>,
  seed?: string,
): FinishChangeParts | null {
  const before = record(change?.before);
  const after = record(change?.after);
  if (after && typeof after.finish === "string") {
    const beforeSeed =
      typeof before?.avatarSeed === "string" ? before.avatarSeed : seed;
    return {
      after: after.finish,
      ...(beforeSeed ? { seed: beforeSeed } : {}),
      ...(before && "finish" in before
        ? { before: typeof before.finish === "string" ? before.finish : null }
        : {}),
    };
  }
  if (change === null && typeof args.finish === "string")
    return { after: args.finish, ...(seed ? { seed } : {}) };
  return null;
}

/**
 * The rest of the change, its finish row taken out, for the shared rows under the orbs. With no row
 * left, nothing is listed from the before and after either: the orbs say it all.
 */
export function withoutFinishRow(change: SettingsChange): SettingsChange {
  const rows: SettingsChangeRow[] = (change.changes ?? []).filter(
    (row) => row.label !== FINISH_ROW,
  );
  return rows.length > 0
    ? { ...change, changes: rows }
    : {
        summary: change.summary,
        changes: [],
        ...(change.affected ? { affected: change.affected } : {}),
      };
}

/**
 * The orbs: the finish before and after, an arrow between. Laid side by side, two orbs and a word
 * each fit the narrowest chat column; a Bot's other settings stay in the rows beneath.
 */
export function FinishChange({
  parts,
  proposed,
}: {
  parts: FinishChangeParts;
  /** Not made yet: the after is a proposal, worded "Will be". */
  proposed: boolean;
}) {
  const showBefore = parts.before !== undefined && parts.seed !== undefined;
  return (
    <div
      className="flex items-center justify-center gap-4 rounded-lg border border-border px-3 py-3"
      data-slot="finish-change"
    >
      {showBefore ? (
        <>
          <FinishFace
            proposed={proposed}
            saved={parts.before ?? null}
            seed={parts.seed ?? ""}
            side="before"
          />
          <IconArrowRight
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground"
          />
        </>
      ) : null}
      <FinishFace
        proposed={proposed}
        saved={parts.after}
        seed={parts.seed ?? ""}
        side="after"
      />
    </div>
  );
}
