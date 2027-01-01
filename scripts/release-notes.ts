/**
 * A pull request's release note, and how notes become a release's section of CHANGELOG.md.
 *
 * CHANGELOG.md is written by the release and by nothing else. Each pull request carries its note in
 * its own description, under a `## Changelog` heading, in the shape CHANGELOG.md uses: lines grouped
 * under a bold heading. A change nobody running OpenBot would notice says `none` there instead.
 *
 *     ## Changelog
 *
 *     **Signing in.**
 *
 *     - **OpenBot Desktop signs in to OpenBot Cloud again.** What changed, for somebody deciding
 *       whether to upgrade.
 *
 * Preparing a release reads the notes of every pull request it ships (scripts/release-prepare.ts)
 * and merges them here: one group per heading, `Before upgrading.` first, the rest in the order
 * they first appear, and each group's lines in the order their pull requests merged.
 */

/** The heading a pull request's note sits under, in its description. */
export const NOTE_HEADING = "## Changelog";

/**
 * Every account the release workflows open their own pull requests as (the release PRs, the merge
 * back after a final, main's images again): the workflow token's, and the CI App's, which
 * Create release PR (release.yml) and Publish release use so those pull requests' required checks
 * start by themselves. One list for every reader (scripts/release-note-check.ts,
 * scripts/release-collect-notes.ts): the v1.2.19 release PR was the first the CI App opened, and
 * the `release note` check, which knew only the workflow token's account, failed it.
 */
export const RELEASE_AUTHORS: readonly string[] = [
  "github-actions[bot]",
  "copilotkit-ci[bot]",
];

/** One bold heading of a release's section and the lines under it. */
export type Group = { heading: string; lines: string[] };

/** What a pull request's description says for the release notes. */
export type Note =
  | { kind: "missing" }
  | { kind: "none" }
  | { kind: "notes"; groups: Group[] }
  | { kind: "invalid"; problems: string[] };

const HEADING = /^##\s+changelog\s*$/i;
const GROUP = /^\*\*(.+?)\*\*\s*$/;
const NONE = /^none\b/i;

/** The group that always comes first in a release's section. */
const FIRST = "before upgrading";

/** The text under a description's `## Changelog` heading, comments taken out, or undefined. */
export function noteSection(
  body: string | null | undefined,
): string | undefined {
  if (!body) return undefined;
  const lines = body
    .replace(/\r\n?/g, "\n")
    .replace(/<!--[\s\S]*?-->/g, "")
    .split("\n");
  let found = false;
  let fence: string | undefined;
  const section: string[] = [];
  for (const line of lines) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker) {
      const [, delimiter, rest] = marker;
      if (fence) {
        if (
          delimiter[0] === fence[0] &&
          delimiter.length >= fence.length &&
          !rest.trim()
        )
          fence = undefined;
      } else if (delimiter[0] === "~" || !rest.includes("`")) {
        fence = delimiter;
      }
    }
    if (!found) {
      if (!fence && HEADING.test(line)) found = true;
      continue;
    }
    // The next heading of the same level or above ends the section.
    if (!fence && /^#{1,2}\s/.test(line)) break;
    section.push(line);
  }
  return found ? section.join("\n") : undefined;
}

/** A heading as groups are matched by: its words, without case or the full stop. */
export const groupKey = (heading: string) =>
  heading
    .trim()
    .replace(/[.:]+$/, "")
    .replace(/\s+/g, " ")
    .toLowerCase();

/** Reads grouped lines: a bold heading on a line of its own, then what belongs under it. */
export function parseGroups(text: string): {
  groups: Group[];
  problems: string[];
} {
  const groups: Group[] = [];
  const problems: string[] = [];
  let current: Group | undefined;
  for (const raw of text.replace(/\r\n?/g, "\n").split("\n")) {
    const line = raw.replace(/\s+$/, "");
    const heading = GROUP.exec(line);
    if (heading) {
      current = { heading: heading[1].trim(), lines: [] };
      groups.push(current);
      continue;
    }
    if (!current) {
      if (line.trim() !== "") {
        problems.push(
          `"${line.trim()}" comes before any heading. Put each line under a bold heading on a line of its own, such as **API.**`,
        );
      }
      continue;
    }
    current.lines.push(line);
  }
  for (const group of groups) {
    while (group.lines.length > 0 && group.lines[0].trim() === "")
      group.lines.shift();
    while (group.lines.length > 0 && group.lines.at(-1)?.trim() === "")
      group.lines.pop();
    if (group.lines.length === 0) {
      problems.push(`**${group.heading}** has nothing under it.`);
    }
  }
  return { groups, problems };
}

/** What a pull request's description says for the release notes. */
export function parseNote(body: string | null | undefined): Note {
  const section = noteSection(body);
  if (section === undefined || section.trim() === "")
    return { kind: "missing" };
  const text = section.trim();
  const { groups, problems } = parseGroups(text);
  if (groups.length === 0 && NONE.test(text)) return { kind: "none" };
  if (problems.length > 0) return { kind: "invalid", problems };
  if (groups.length === 0) return { kind: "missing" };
  return { kind: "notes", groups };
}

/**
 * Merges the notes of several pull requests, oldest first, into one section's groups: one group per
 * heading, `Before upgrading.` first, the rest in the order they first appear.
 */
export function combineNotes(notes: Group[][]): Group[] {
  const byKey = new Map<string, Group>();
  for (const groups of notes) {
    for (const group of groups) {
      const key = groupKey(group.heading);
      const merged = byKey.get(key);
      if (merged) {
        merged.lines.push(...group.lines);
      } else {
        byKey.set(key, { heading: group.heading, lines: [...group.lines] });
      }
    }
  }
  const all = [...byKey.values()];
  return [
    ...all.filter((group) => groupKey(group.heading) === FIRST),
    ...all.filter((group) => groupKey(group.heading) !== FIRST),
  ];
}

/** A section's body as CHANGELOG.md writes it, without its `## ` version heading. */
export function renderGroups(groups: Group[]): string {
  return groups
    .map((group) => `**${group.heading}**\n\n${group.lines.join("\n")}`)
    .join("\n\n");
}
