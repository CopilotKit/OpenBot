/** A pause this long between two messages puts the day and time over the later one. */
export const PAUSE_MS = 30 * 60 * 1000;

/**
 * The messages that get the day and time over them ("Today, 11:45 AM"), oldest first: the first
 * message, and each one written after a pause from the one before.
 *
 * A LINE MARKS A PAUSE AFTER A KNOWN TIME, NEVER A TIME THAT BECAME KNOWN. Under messages with no time
 * nothing says how long ago they were written, so the first timed message under them gets no line;
 * the next real pause does. FOUND ON STAGING 348 (1 Jan 2027): after Hand back, a job's thread drew
 * "Today" between the Bot's steps and its answer, everything in it written that day. The web app's
 * day labels keep the same rule (app/src/lib/message-time.ts `dayStarts`).
 */
export function dayLines(
  messages: readonly { id: string; createdAt?: string | null }[],
): Set<string> {
  const lines = new Set<string>();
  let previous = Number.NaN;
  messages.forEach((message, index) => {
    const at = message.createdAt ? Date.parse(message.createdAt) : Number.NaN;
    if (Number.isNaN(at)) return;
    if (index === 0 || (!Number.isNaN(previous) && at - previous > PAUSE_MS))
      lines.add(message.id);
    previous = at;
  });
  return lines;
}
