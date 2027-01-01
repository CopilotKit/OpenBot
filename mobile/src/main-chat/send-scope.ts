/**
 * WHAT SEND WILL DO, said on the line above the message box before the person sends.
 *
 * Tagging Bots means different things in different places (the design's composer scope):
 * - in a Bot's main chat, the message still goes to that Bot, which works with the tagged Bots and
 *   reports back there, while the person stays: "Work with Sales and Finance" (the web app's
 *   app/src/lib/main-chat/send-scope.ts says why);
 * - inside a subthread, a tag adds a Bot that isn't in it yet: "Add to this subthread · Sales", and
 *   one already in it is simply addressed: "Message Sales".
 *
 * Only a tag the person placed counts (a chip in the message box, never a name typed as words), and
 * the chat's own lead Bot is never a tag. The line is hidden while nothing is tagged and while the
 * person is replying to one request (that reply goes to the request, whatever it says).
 */

export type ChatPlace =
  | { kind: "main"; lead: string }
  | { kind: "subthread"; lead: string; partners: readonly string[] };

export type SendScope = {
  /**
   * `hand-off`: to the main chat's own Bot, to work with the tagged Bots. `new-subthread`: a new
   * subthread with them, only ever asked for on purpose, never from a tag alone.
   */
  action: "hand-off" | "new-subthread" | "add" | "message";
  /** The tagged Bots, in the order they were tagged. */
  botIds: readonly string[];
};

/** Whether a Bot can be tagged here: never the main chat's own Bot; in a subthread, the lead only once it has partners. */
export function canTag(place: ChatPlace, botId: string): boolean {
  if (place.kind === "main") return botId !== place.lead;
  return botId !== place.lead || place.partners.length > 0;
}

/** What Send will do with these tags, or null when the line is hidden. */
export function sendScope(
  place: ChatPlace,
  tagged: readonly string[],
  { replying = false }: { replying?: boolean } = {},
): SendScope | null {
  if (replying) return null;
  const botIds = [...new Set(tagged)].filter((id) => canTag(place, id));
  if (botIds.length === 0) return null;
  if (place.kind === "main") return { action: "hand-off", botIds };
  const added = botIds.some(
    (id) => id !== place.lead && !place.partners.includes(id),
  );
  return { action: added ? "add" : "message", botIds };
}

/**
 * Names joined as English joins them: "Sales", "Sales and Finance", "Sales, Finance, and Ops". The web app asks
 * `Intl.ListFormat`; the phone's JavaScript engine (Hermes) may not have it, so the same words are written out here
 * where it doesn't (tests/main-chat-parity.test.ts holds the two to the same answers).
 */
export function joinNames(names: readonly string[]): string {
  const ListFormat = (Intl as { ListFormat?: typeof Intl.ListFormat })
    .ListFormat;
  if (typeof ListFormat === "function")
    return new ListFormat("en", { style: "long", type: "conjunction" }).format(
      names,
    );
  if (names.length <= 2) return names.join(" and ");
  return `${names.slice(0, -1).join(", ")}, and ${names.at(-1)}`;
}

/** The line's words: "Work with Sales and Finance". */
export function sendScopeWords(
  scope: SendScope,
  nameOf: (botId: string) => string,
): string {
  const names = joinNames(scope.botIds.map(nameOf));
  switch (scope.action) {
    case "hand-off":
      return `Work with ${names}`;
    case "new-subthread":
      return `New Subthread with ${names}`;
    case "add":
      return `Add to this subthread · ${names}`;
    case "message":
      return `Message ${names}`;
  }
}
