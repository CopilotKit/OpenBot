import type { TurnOrigin } from "./api/generated/model";

/**
 * What the phone app draws for what started a turn nobody typed (`origin` on a message), as the web
 * app draws it (`TurnOriginLine` in app/src/components/channels/chat-transcript.tsx): the app's own
 * line, never a message in the person's name or the Bot's (David, 2026-12-08).
 *
 * - `chip`: a line, and under it the thing it names (the item, the task, what another Bot asked for)
 *   as a chip, so a long title wraps in the narrow column.
 * - `event`: one muted line with the clock, as a routine's firing is drawn.
 *
 * Null for a kind this app does not know, or one missing what it needs: nothing is drawn.
 */
export type OriginLine =
  | {
      kind: "chip";
      icon: "radar" | "task" | "handoff";
      label: string;
      text: string;
    }
  | { kind: "event"; icon: "clock"; text: string };

const said = (text: string | undefined): text is string =>
  typeof text === "string" && text.trim() !== "";

/** `manual/requested` reads as "manual"; anything else keeps its event type beside the source. */
function describeTrigger(trigger: string): string {
  const [source, type] = trigger.split("/", 2);
  if (!type || type === "requested") return source ?? trigger;
  return `${source} · ${type}`;
}

export function originLine(
  origin: TurnOrigin | null | undefined,
): OriginLine | null {
  if (!origin) return null;
  switch (origin.kind) {
    case "item":
      return said(origin.title)
        ? {
            kind: "chip",
            icon: "radar",
            label: "You asked it to work on",
            text: origin.title,
          }
        : null;
    case "routine":
      return said(origin.instruction)
        ? {
            kind: "event",
            icon: "clock",
            text: `Routine ran. ${origin.instruction}`,
          }
        : null;
    case "task":
      return said(origin.title)
        ? {
            kind: "chip",
            icon: "task",
            label: "Handed off from your conversation",
            text: origin.title,
          }
        : null;
    case "handoff":
      return said(origin.from) && said(origin.task)
        ? {
            kind: "chip",
            icon: "handoff",
            label: `${origin.from} asked for this on your behalf`,
            text: origin.task,
          }
        : null;
    case "follow-up":
      return said(origin.reason)
        ? {
            kind: "event",
            icon: "clock",
            text: `Follow-up ran. ${origin.reason}`,
          }
        : null;
    case "goal":
      return said(origin.instruction) && said(origin.trigger)
        ? {
            kind: "event",
            icon: "clock",
            text: `Worked on a goal. Trigger: ${describeTrigger(origin.trigger)}. ${origin.instruction}`,
          }
        : null;
    default:
      return null;
  }
}
