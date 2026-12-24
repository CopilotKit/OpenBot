/**
 * How the Bot prompt's text is laid out: paragraphs joined with a blank line, and each section
 * in a tag named for what it holds. Shared by every section file in this folder.
 */

/**
 * These line arrays use `""` as a paragraph break. Joining a whole array with `" "` would collapse
 * those breaks into a double space instead of a real paragraph gap, turning the prompt into one
 * run-on block. Join each paragraph's lines with a space, then join paragraphs with a blank line.
 */
export function asParagraphs(lines: readonly string[]): string {
  return lines
    .reduce<string[]>(
      (paragraphs, line) => {
        if (line === "") {
          paragraphs.push("");
          return paragraphs;
        }
        const last = paragraphs.length - 1;
        paragraphs[last] = paragraphs[last]
          ? `${paragraphs[last]} ${line}`
          : line;
        return paragraphs;
      },
      [""],
    )
    .join("\n\n");
}

/**
 * One section of a Bot's prompt, in a tag named for what it holds.
 *
 * The prompt used to be one flat run of paragraphs from about a dozen sources, and a model reading
 * it could not tell where the Bot's own job ended and the platform's rules began. Current vendor
 * guidance agrees: separate sections in tags, one style used throughout, in a fixed order. A blank
 * body gives nothing, so a prompt never carries an empty pair of tags.
 */
export function promptSection(
  tag: string,
  body: string | null | undefined,
): string[] {
  const trimmed = body?.trim();
  return trimmed ? [`<${tag}>\n${trimmed}\n</${tag}>`] : [];
}
