// What a move leaves in the earlier OpenBot, for the person to read before it is removed. Numbers
// only: never a name or a title.

export interface LeftOut {
  kind: string;
  count: number;
}

const SKILLS: Record<string, (count: number) => string> = {
  skillsWaiting: (count) =>
    count === 1
      ? "1 skill suggestion waiting for your review"
      : `${count} skill suggestions waiting for your review`,
  skillsRejected: (count) =>
    count === 1
      ? "1 rejected skill suggestion"
      : `${count} rejected skill suggestions`,
  skillVersions: (count) =>
    count === 1
      ? "1 old version of a learned skill, or a skill that was removed"
      : `${count} old versions of learned skills, including skills that were removed`,
};

const RECORDINGS = "platformRecordings";
const BOT_TESTS = "platformBotTests";

function joined(parts: string[]): string {
  if (parts.length < 2) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** The sentences for `left`, for the whole list; none when nothing is left out. */
export function leftOutSaid(left: readonly LeftOut[]): string[] {
  const some = left.filter(({ count }) => count > 0);
  const said: string[] = [];

  const skills = Object.entries(SKILLS).flatMap(([kind, part]) =>
    some
      .filter((one) => one.kind === kind)
      .map(({ count }) => ({ count, part: part(count) })),
  );
  if (skills.length > 0) {
    const one = skills.reduce((all, { count }) => all + count, 0) === 1;
    said.push(
      `Removing your earlier OpenBot also deletes ${joined(skills.map(({ part }) => part))}. ${
        one ? "It doesn't" : "They don't"
      } move here, and this can't be undone.`,
    );
  }

  const recordings = some.some(({ kind }) => kind === RECORDINGS);
  const tests = some.some(({ kind }) => kind === BOT_TESTS);
  if (recordings || tests) {
    const what =
      recordings && tests
        ? "Recordings in Platform and tests of your Bots there"
        : recordings
          ? "Recordings in Platform"
          : "Tests of your Bots in Platform";
    said.push(
      `${what} don't move. They're deleted when your earlier OpenBot is removed.`,
    );
  }

  // A kind this version doesn't know is still said, with its number.
  for (const { kind, count } of some) {
    if (kind in SKILLS || kind === RECORDINGS || kind === BOT_TESTS) continue;
    said.push(
      count === 1
        ? "1 more item from your earlier OpenBot doesn't move. It's deleted when your earlier OpenBot is removed."
        : `${count} more items from your earlier OpenBot don't move. They're deleted when your earlier OpenBot is removed.`,
    );
  }
  return said;
}
