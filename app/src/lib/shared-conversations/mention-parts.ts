/**
 * A message's words cut into plain runs and the names it mentions (`@Sales`), so each mention can be
 * drawn as the design's chip (its `mentionParts` and `mentionHTML`): the Bot's orb or the person's
 * face, and the name.
 *
 * A sent message keeps only its words (`@Name` flattened by the composer), so a mention is found by
 * name: `@` at the start or after a space or an opening bracket, then the longest name in the
 * conversation that follows it, ending at a word's end. "@Sales Ops" with a Bot named "Sales Ops"
 * and another named "Sales" is the first; "@Salesforce" is nobody. Names are matched as written,
 * case and all: the composer wrote them so.
 */
export type MentionTarget = { id: string; name: string };

export type MentionPart =
  | { text: string }
  | { text: string; target: MentionTarget };

const WORD = /[\p{L}\p{N}_]/u;

export function mentionParts(
  text: string,
  targets: readonly MentionTarget[],
): MentionPart[] {
  const named = targets
    .filter((target) => target.name.length > 0)
    .toSorted((a, b) => b.name.length - a.name.length);
  const parts: MentionPart[] = [];
  let plain = "";
  let index = 0;
  while (index < text.length) {
    const before = text[index - 1];
    const at =
      text[index] === "@" &&
      (before === undefined || /[\s([{"'“‘]/u.test(before));
    const found = at
      ? named.find((target) => {
          if (!text.startsWith(target.name, index + 1)) return false;
          const next = text[index + 1 + target.name.length];
          return next === undefined || !WORD.test(next);
        })
      : undefined;
    if (found) {
      if (plain) parts.push({ text: plain });
      plain = "";
      parts.push({ text: `@${found.name}`, target: found });
      index += 1 + found.name.length;
      continue;
    }
    plain += text[index];
    index += 1;
  }
  if (plain) parts.push({ text: plain });
  return parts;
}
