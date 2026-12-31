/**
 * Which people's lines in a shared conversation are headed with their name and face.
 *
 * Repeated speaker labels are grouped (the design's "Group repeated speaker labels"): a person's
 * message right after another of theirs carries no label of its own. Anything else between the two
 * starts a new group: a Bot's line, a line about who joined or left, or someone else's message. The
 * reader's own messages are never labelled: the side they are on says who sent them.
 */
export function labelledLines(
  lines: readonly {
    id: string;
    /** The person who sent it, for a person's line. */
    ownerUserId: string;
    /** The Bot that said it; null for a person's line. */
    agentId: string | null;
    /** A line the server wrote about who joined or left. */
    event?: unknown;
  }[],
  me: string | undefined,
): ReadonlySet<string> {
  const labelled = new Set<string>();
  let previous: string | null = null;
  for (const line of lines) {
    if (line.event !== undefined || line.agentId !== null) {
      previous = null;
      continue;
    }
    if (line.ownerUserId !== me && line.ownerUserId !== previous)
      labelled.add(line.id);
    previous = line.ownerUserId;
  }
  return labelled;
}
