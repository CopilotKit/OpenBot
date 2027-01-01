import type { Bot, Task, TurnOrigin } from "./api/generated/model";

/**
 * What the phone app draws for what started a turn nobody typed (`origin` on a message), as the web
 * app draws it (`TurnOriginLine` in app/src/components/channels/chat-transcript.tsx): the app's own
 * line, never a message in the person's name or the Bot's (David, 2026-12-08).
 *
 * - `chip`: a line, and under it the thing it names (the item, the task, what another Bot asked for,
 *   what a Bot passed on) as a chip, so a long title wraps in the narrow column. `taskId`, when
 *   there is one, names the task whose Bot sent it: the line then says "Sent from" that Bot and
 *   leads back to the conversation that asked ({@link sentFrom}), as on the web app.
 * - `event`: one muted line with its icon, as a routine's firing is drawn.
 *
 * Null for a kind this app does not know, or one missing what it needs: nothing is drawn.
 */
export type OriginLine =
  | {
      kind: "chip";
      icon: "radar" | "task" | "handoff";
      label: string;
      text: string;
      taskId?: string;
    }
  | { kind: "event"; icon: "clock" | "plug" | "browser"; text: string };

const said = (text: string | undefined): text is string =>
  typeof text === "string" && text.trim() !== "";

/** `manual/requested` reads as "manual"; anything else keeps its event type beside the source. */
function describeTrigger(trigger: string): string {
  const [source, type] = trigger.split("/", 2);
  if (!type || type === "requested") return source ?? trigger;
  return `${source} · ${type}`;
}

/** What the person did that lets a task carry on, and where it goes on from, as the web app says it. */
function carriedOn(origin: TurnOrigin): OriginLine | null {
  switch (origin.why) {
    case "app-ready":
      return said(origin.app)
        ? {
            kind: "event",
            icon: "plug",
            text: `${origin.app} is ready for this Bot. The task carries on from the step that needed it.`,
          }
        : null;
    case "handed-back":
      return {
        kind: "event",
        icon: "browser",
        text: "You handed the Bot's browser back. The task carries on from the page as it is now.",
      };
    case "declined":
      return {
        kind: "event",
        icon: "browser",
        text: "You chose not to take over the Bot's browser. The task carries on without it.",
      };
    case "typed-secret":
      return {
        kind: "event",
        icon: "browser",
        text: "You typed what it asked for into the page. The task carries on from the page as it is now.",
      };
    default:
      return null;
  }
}

export function originLine(
  origin: TurnOrigin | null | undefined,
): OriginLine | null {
  if (!origin) return null;
  const task = said(origin.taskId) ? { taskId: origin.taskId } : {};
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
            ...task,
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
    case "passed-on":
      return said(origin.message)
        ? {
            kind: "chip",
            icon: "task",
            label: "Passed on from your conversation",
            text: origin.message,
            ...task,
          }
        : null;
    case "carried-on":
      return carriedOn(origin);
    default:
      return null;
  }
}

/**
 * Which Bot sent a task, on the line that opens its conversation, as the web app's `SentFromLabel`
 * (app/src/components/tasks/task-thread.tsx) says it. The phone doesn't import the web app's rule
 * (app/src/lib/tasks/opened-by.ts); it applies the same rule here on its own: "Sent from" the task's
 * own Bot, which handed the work out and does it, and the conversation that asked for it to go back
 * to. Which of the Bot's agents runs the work is never named here as if another Bot
 * had been sent it (staging, candidate 290: "sent by General Assistant to OpenBot"). Before the task
 * is read, the Bot reads as "your Bot" and there is nowhere to go yet; a check-in's task has no
 * conversation that asked.
 */
export function sentFrom(
  task: Pick<Task, "botId" | "originConversationId"> | undefined,
  bots: readonly Pick<Bot, "id" | "name">[] | undefined,
): { label: string; conversationId: string | null } {
  const name = bots?.find((bot) => bot.id === task?.botId)?.name;
  return {
    label: `Sent from ${name ?? "your Bot"}`,
    conversationId: task?.originConversationId ?? null,
  };
}
