/**
 * Written by scripts/generate-mobile-shared.ts from shared/membership-words.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * A SHARED CONVERSATION'S MEMBERSHIP LINES IN WORDS: the one place the web app and OpenBot Mobile (a word-for-word
 * copy, mobile/src/shared-copy/membership-words.ts, written by scripts/generate-mobile-shared.ts) say who was added,
 * taken out, left or made the owner. Each app kept its own copy of these words, and the two drifted: the phone said
 * "Ada made Grace the owner" before the web app had the case. Now there is one.
 *
 * The server writes each change into the transcript as a `system` line with an `event`. Back-to-back lines with the
 * same action by the same person are said as one, as Slack and Teams say who joined and left ("Ada added Grace and
 * Lin"); the reader is "you"; and a line the app can't say, for an action it doesn't know or someone it can't name, is
 * the server's own sentence, which names them.
 *
 * Imports nothing and draws nothing: each app reads its own message type into a {@link MembershipEvent} and draws the
 * line itself.
 */

/** What happened to the conversation, as a membership line says it. */
export type MembershipEvent = {
  /**
   * `added`, `removed`, `left`, `bot_added`, `bot_removed`, `started_from`, `joined`, `owner_changed` (`actorId`
   * made `personId` the owner) or `took_over` (`actorId` took the conversation over, and drives it now); the list
   * can grow, and a line with an action the app doesn't know is said in the server's own sentence (`text`).
   */
  action: string;
  /** Who did it: a person's id. */
  actorId?: string;
  /** The person it happened to. */
  personId?: string;
  /** The Bot it happened to. */
  botId?: string;
  /** For `started_from`: the conversation this one was started from. */
  startedFrom?: string;
  /** The server's sentence for the line. */
  text: string;
};

/** Who the app can name: the reader, and the people and Bots in the conversation now, by id. */
export type MembershipNames = {
  me: string | undefined;
  people: ReadonlyMap<string, string>;
  bots: ReadonlyMap<string, string>;
};

/** The actions whose back-to-back lines are said as one. */
export const MERGED_ACTIONS: ReadonlySet<string> = new Set([
  "added",
  "removed",
  "left",
  "bot_added",
  "bot_removed",
]);

/**
 * Back-to-back membership lines with the same action by the same person, as one: the first line of each run, with
 * every event in it, by the first line's id. Any other line (one without an event) ends a run. A line whose action
 * isn't merged stands alone. Lines given oldest first.
 */
export function membershipRuns(
  lines: readonly { id: string; event?: MembershipEvent | null }[],
): Map<string, MembershipEvent[]> {
  const heads = new Map<string, MembershipEvent[]>();
  let run: { id: string; action: string; actorId?: string } | null = null;
  for (const line of lines) {
    const event = line.event;
    if (!event) {
      run = null;
      continue;
    }
    if (
      run &&
      MERGED_ACTIONS.has(event.action) &&
      run.action === event.action &&
      run.actorId === event.actorId
    ) {
      heads.get(run.id)?.push(event);
      continue;
    }
    run = { id: line.id, action: event.action, actorId: event.actorId };
    heads.set(line.id, [event]);
  }
  return heads;
}

/** A list of names as a sentence says it: "Ada", "Ada and Grace", "Ada, Grace and Lin". */
export function listSaid(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * One run of membership events in words, naming the reader "you": "Ada added Grace and Lin", "You removed Planner",
 * "Grace left", "Ada made Grace the owner", "Ada took over this conversation".
 */
export function membershipSaid(
  run: readonly MembershipEvent[],
  who: MembershipNames,
): string {
  const first = run[0];
  if (!first) return "";
  /*
   * SOMEONE NO LONGER HERE IS STILL NAMED. The names the app has are the people and Bots in the conversation now, and
   * a line about leaving or being taken out is about someone who isn't: read from those alone, "You removed Ines" came
   * out "You removed someone", and every Bot taken out "a Bot no longer here". Slack and Teams keep the name in the
   * line ("Ana removed Ines from the conversation"). Where the app can't name everyone in a line, it says the server's
   * sentence, which names them.
   */
  const knows = (event: MembershipEvent) =>
    [event.actorId, event.personId].every(
      (id) => id === undefined || id === who.me || who.people.has(id),
    ) &&
    (event.botId === undefined || who.bots.has(event.botId));
  if (MERGED_ACTIONS.has(first.action) && !run.every(knows))
    return run.map((event) => event.text).join(" ");
  const person = (id: string | undefined, capital: boolean) =>
    id !== undefined && id === who.me
      ? capital
        ? "You"
        : "you"
      : (id && who.people.get(id)) || (capital ? "Someone" : "someone");
  const bot = (id: string | undefined) =>
    (id && who.bots.get(id)) || "a Bot no longer here";
  const actor = person(first.actorId, true);
  const people = listSaid(run.map((event) => person(event.personId, false)));
  const bots = listSaid(run.map((event) => bot(event.botId)));
  switch (first.action) {
    case "added":
      return `${actor} added ${people}`;
    case "removed":
      return `${actor} removed ${people}`;
    case "left":
      return `${listSaid(run.map((event) => person(event.actorId ?? event.personId, true)))} left`;
    case "bot_added":
      return `${actor} added ${bots}`;
    case "bot_removed":
      return `${actor} removed ${bots}`;
    case "started_from":
      return first.actorId
        ? `${actor} started this conversation from another one. Nothing said there is copied here.`
        : first.text;
    // "Ada made Grace the owner", "You made Grace the owner", "Ada made you the owner"; never merged, and the
    // server's sentence for somebody the app can't name now.
    case "owner_changed":
      return knows(first) && first.personId
        ? `${actor} made ${person(first.personId, false)} the owner`
        : first.text;
    // "Ada took over this conversation", "You took over this conversation"; never merged, and the server's
    // sentence when the app can't name who took it over.
    case "took_over":
      return knows(first) && first.actorId
        ? `${actor} took over this conversation`
        : first.text;
    default:
      return first.text;
  }
}
