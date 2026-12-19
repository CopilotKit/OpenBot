/*
 * A person named on a Bot admin screen or card, said to whoever is looking: "you" when they are the
 * viewer, their name for anybody else. Every Bot admin wording that names a person goes through
 * these, so none of them says "Nothing went to Morgan Reyes's conversation" to Morgan, or "for
 * Marcus" to Marcus (17 Dec 2026). Sharing's own rows already said "(you)" and are the model:
 * the leaders' sharing and activity lists do the same (Google Drive's "me", Slack's "(you)").
 */

/** A person a screen names: their id, to tell the viewer, and their name for anybody else. */
export type NamedPerson = { id?: string | null; name: string };

/** Whether the person is the one looking. */
export function isViewer(
  person: NamedPerson | null | undefined,
  viewerId: string | null | undefined,
): boolean {
  return Boolean(person?.id && viewerId && person.id === viewerId);
}

/** At the start of a sentence: "You" or their name. */
export function subjectWords(
  person: NamedPerson,
  viewerId: string | null | undefined,
): string {
  return isViewer(person, viewerId) ? "You" : person.name;
}

/** In the middle or at the end of a sentence: "you" or their name. */
export function objectWords(
  person: NamedPerson,
  viewerId: string | null | undefined,
): string {
  return isViewer(person, viewerId) ? "you" : person.name;
}

/** Whose: "your" or "Marcus Bell's". */
export function possessiveWords(
  person: NamedPerson,
  viewerId: string | null | undefined,
): string {
  return isViewer(person, viewerId) ? "your" : `${person.name}'s`;
}

/** A row that lists people, as Sharing's do: "Morgan Reyes (you)" or their name. */
export function rowWords(
  person: NamedPerson,
  viewerId: string | null | undefined,
): string {
  return isViewer(person, viewerId) ? `${person.name} (you)` : person.name;
}

/** A person or a team in a sharing list: a person reads "(you)" on their own row; a team never does. */
export function memberRowWords(
  member: { principal: { type: string; id: string }; name: string },
  viewerId: string | null | undefined,
): string {
  return member.principal.type === "user"
    ? rowWords({ id: member.principal.id, name: member.name }, viewerId)
    : member.name;
}

/** The caption once someone's sharing changed: "Your sharing, changed." to them. */
export function sharingChangedWords(
  principal: { type: string; id: string; name: string },
  viewerId: string | null | undefined,
): string {
  if (principal.type === "user" && isViewer(principal, viewerId))
    return "Your sharing, changed.";
  return `${principal.name}’s sharing, changed.`;
}

/**
 * "edited by Maya Chen Dec 7", "edited by you Dec 7" to Maya, or "edited Dec 7" when nobody is known:
 * a file's line of who changed it last.
 */
export function byLine(
  word: string,
  by: { id?: string | null; name: string | null } | null | undefined,
  day: string | null,
  viewerId: string | null | undefined,
): string | null {
  const who = by?.name
    ? objectWords({ id: by.id, name: by.name }, viewerId)
    : null;
  const parts = [who ? `${word} by ${who}` : null, day].filter(Boolean);
  if (parts.length === 0) return null;
  return who ? parts.join(" ") : `${word} ${parts.join(" ")}`;
}

/**
 * Check someone's access, on the Sharing tab and on `manage_bot_access`'s card alike: the result's
 * heading, the line for a Bot not shared with them, and the person on a row of how it reaches them.
 */
export function accessCheckWords(
  person: NamedPerson,
  viewerId: string | null | undefined,
): { region: string; notShared: string; result: string; person: string } {
  const you = isViewer(person, viewerId);
  const first = person.name.split(" ")[0] || person.name;
  return {
    region: `Access for ${you ? "you" : person.name}`,
    notShared: `This Bot isn't shared with ${you ? "you" : "them"}.`,
    result: `Result for ${you ? "you" : first}`,
    person: rowWords(person, viewerId),
  };
}
