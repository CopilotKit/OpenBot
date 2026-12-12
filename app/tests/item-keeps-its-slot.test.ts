import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * A row is an `Item`, and `PageRows` lays its rows out by the slot each Item carries
 * (`[data-slot=item]`): their padding, their height, where their words start. An Item given a
 * data-slot of its own drops out of that and sits indented under the rows beside it. That shipped
 * more than once (a proactive check's How often row, then a Bot's event wake-ups, recent looks and
 * held-back items on its Proactivity tab), each time fixed for the one row. A row that needs a name
 * of its own takes `data-row`, which nothing lays out by.
 */

const SRC = join(import.meta.dir, "../src");

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "generated") yield* sources(path);
    } else if (entry.name.endsWith(".tsx")) yield path;
  }
}

/** Each `<Item ...>` opening tag's own props, up to the `>` that closes it outside any braces. */
function itemTags(text: string): string[] {
  const tags: string[] = [];
  for (const match of text.matchAll(/<Item(?=[\s>])/g)) {
    let depth = 0;
    let end = match.index + match[0].length;
    for (; end < text.length; end++) {
      const char = text[end];
      if (char === "{") depth++;
      else if (char === "}") depth--;
      else if (char === ">" && depth === 0) break;
    }
    tags.push(text.slice(match.index, end));
  }
  return tags;
}

/** Props outside any braces: what this tag itself sets, not an element passed in `render`. */
const ownProps = (tag: string) => {
  let depth = 0;
  let own = "";
  for (const char of tag) {
    if (char === "{") depth++;
    if (depth === 0) own += char;
    if (char === "}") depth--;
  }
  return own;
};

test("no row sets its own data-slot, so every row keeps its place in a list", () => {
  const found = [...sources(SRC)]
    .filter((path) => !path.endsWith("components/ui/item.tsx"))
    .flatMap((path) =>
      itemTags(readFileSync(path, "utf8"))
        .filter((tag) => /\sdata-slot=/.test(ownProps(tag)))
        .map((tag) => `${relative(SRC, path)}: ${tag.replace(/\s+/g, " ")}`),
    );
  expect(found).toEqual([]);
});

test("the rule finds a row that sets its own slot, and leaves one that doesn't", () => {
  const offending = itemTags(
    `<Item data-row="ok" size="sm">a</Item><Item\n  data-slot="wake-up"\n  render={<Link data-slot="x" />}\n>b</Item>`,
  ).filter((tag) => /\sdata-slot=/.test(ownProps(tag)));
  expect(offending).toHaveLength(1);
  expect(offending[0]).toContain('data-slot="wake-up"');
});
