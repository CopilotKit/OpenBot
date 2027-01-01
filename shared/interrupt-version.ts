import { textHash } from "./context-summary";

/**
 * WHICH VERSION OF A BOT'S OWN INTERRUPT A PERSON ANSWERED.
 *
 * A Bot connected over AG-UI pauses its run with an interrupt (docs.ag-ui.com, concepts/interrupts)
 * and the next run's `resume` answers it by its id. The id alone does not say what was asked: a Bot
 * can raise the same id again with other words, another tool call or another answer shape (a
 * LangGraph node that interrupts again after a resume keeps its id). An "Allow" given to what the
 * card showed then must never answer what the Bot asks now.
 *
 * So the version is a digest of what the interrupt asks: its id, its words, the tool call it is
 * about, the shape of the answer it wants and its expiry, as the interrupt carried them. The browser
 * sends the version it drew beside its answer (`INTERRUPT_VERSIONS_PROP`); the server keeps the
 * version of each interrupt it saved and refuses an answer for any other, as an approval's answer
 * names the version the person saw. The same rule on both sides, so they never disagree.
 *
 * Not a secret and not a signature: it says which version, nothing about who. Who may answer is the
 * server's own check.
 */

/** What the rule reads of an AG-UI `Interrupt`. */
export type InterruptContent = {
  id: string;
  message?: unknown;
  toolCallId?: unknown;
  responseSchema?: unknown;
  expiresAt?: unknown;
};

/**
 * Where the browser puts the versions it answered, in a run's `forwardedProps`: a map from each
 * answered interrupt's id to its version.
 */
export const INTERRUPT_VERSIONS_PROP = "openbotInterruptVersions";

/** A value in one spelling whatever order its keys were written in. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value as Record<string, unknown>)
        .sort()
        .map((key) => [
          key,
          canonical((value as Record<string, unknown>)[key]),
        ]),
    );
  return value;
}

/** The version of what an interrupt asks. */
export function interruptVersion(interrupt: InterruptContent): string {
  const asked = canonical({
    id: interrupt.id,
    message: typeof interrupt.message === "string" ? interrupt.message : null,
    toolCallId:
      typeof interrupt.toolCallId === "string" ? interrupt.toolCallId : null,
    responseSchema:
      interrupt.responseSchema && typeof interrupt.responseSchema === "object"
        ? interrupt.responseSchema
        : null,
    expiresAt:
      typeof interrupt.expiresAt === "string" ? interrupt.expiresAt : null,
  });
  return `iv1_${textHash(JSON.stringify(asked))}`;
}

/** The versions a run's forwarded props carry, by interrupt id: only well-formed entries. */
export function interruptVersionsOf(
  forwardedProps: unknown,
): ReadonlyMap<string, string> {
  const carried =
    forwardedProps && typeof forwardedProps === "object"
      ? (forwardedProps as Record<string, unknown>)[INTERRUPT_VERSIONS_PROP]
      : undefined;
  if (!carried || typeof carried !== "object" || Array.isArray(carried))
    return new Map();
  return new Map(
    Object.entries(carried as Record<string, unknown>).flatMap(
      ([id, version]) =>
        typeof version === "string" && version.length <= 64
          ? [[id, version] as const]
          : [],
    ),
  );
}
