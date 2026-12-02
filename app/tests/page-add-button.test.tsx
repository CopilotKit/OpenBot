import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { PageAddButton } from "@/components/layout/page-shell";
import { settleReactWork } from "./settle-react-work";

/*
 * ONE FILLED ADD BUTTON ON A LIST PAGE, DRAWN ONCE. A list page's main add action is
 * `PageAddButton` in `PageShell`'s `action`: filled, the page-action size, a plus and a short label.
 * Before it, Bots, Skills, Memory, Vault and the rest each drew that button by hand, as ghost,
 * outline, large or down in a section, so no two pages matched.
 *
 * Two parts: what `PageAddButton` draws, and a read of every page's header action under app/src,
 * so a page that draws its add button by hand again fails here.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function draw(node: ReactNode) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => node }),
  });
  return render(<RouterProvider router={router as never} />);
}

const classes = (element: HTMLElement) => element.className.split(" ");

describe("PageAddButton", () => {
  test("a link: filled, the page-action size, with a plus", async () => {
    const view = draw(
      <PageAddButton link={{ to: "/teams/new" }}>New team</PageAddButton>,
    );
    const link = await view.findByRole("button", { name: "New team" });
    expect(link.getAttribute("href")).toBe("/teams/new");
    expect(classes(link)).toContain("bg-primary");
    expect(classes(link)).toContain("h-10");
    expect(link.querySelector("svg")).not.toBeNull();
  });

  test("a press, for a page that opens its own dialog", async () => {
    let pressed = 0;
    const view = draw(
      <PageAddButton onClick={() => pressed++}>Add fact</PageAddButton>,
    );
    const button = await view.findByRole("button", { name: "Add fact" });
    expect(button.getAttribute("href")).toBeNull();
    expect(classes(button)).toContain("bg-primary");
    button.click();
    expect(pressed).toBe(1);
  });
});

const SRC = join(import.meta.dir, "../src");

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory())
      return name === "generated" ? [] : sources(path);
    return /\.tsx$/.test(name) ? [path] : [];
  });
}

/** The text from `start` to the bracket that closes the one at `start`. */
function balanced(text: string, start: number): string {
  const open = text[start] as string;
  const close = ({ "{": "}", "(": ")" } as Record<string, string>)[open];
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === open) depth++;
    else if (text[i] === close && --depth === 0)
      return text.slice(start, i + 1);
  }
  return text.slice(start);
}

/** The opening tag that starts at `start`: up to the first `>` outside braces and quotes. */
function openingTag(text: string, start: number): string {
  let depth = 0;
  let quote: string | null = null;
  for (let i = start; i < text.length; i++) {
    const c = text[i] as string;
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "`") quote = c;
    else if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (c === ">" && depth === 0) return text.slice(start, i + 1);
  }
  return text.slice(start);
}

/**
 * Each header action in a file: the `action={…}` of every `<PageShell` and `<BotSubpage`, with the
 * body of any `const` it names in the same file (`action={addRule}`, `action={newTeam()}`).
 */
function headerActions(text: string): string[] {
  const found: string[] = [];
  for (const open of text.matchAll(/<(PageShell|BotSubpage)\b/g)) {
    const tag = openingTag(text, open.index);
    const at = tag.indexOf("action={");
    if (at === -1) continue;
    const expression = balanced(tag, at + "action=".length);
    const named = [...expression.matchAll(/\b([a-zA-Z_]\w*)\b/g)].flatMap(
      ([, name]) => {
        const definition = text.match(new RegExp(`const ${name} = `));
        if (!definition?.index) return [];
        const body = text.slice(definition.index + definition[0].length);
        return [body.startsWith("(") ? balanced(body, 0) : body.split(";")[0]];
      },
    );
    found.push([expression, ...named].join("\n"));
  }
  return found;
}

/*
 * Apps still draws its Add custom MCP by hand on `main`. #2646 moves it into the page's own toolbar,
 * which is where Apps keeps its add; take the entry off when that lands.
 */
const NOT_YET = ["routes/_authed/_app/connections.index.tsx"];

describe("every page's header", () => {
  const pages = sources(SRC).map((path) => ({
    file: relative(SRC, path),
    actions: headerActions(readFileSync(path, "utf8")),
  }));
  const handDrawn = pages
    .filter(({ actions }) => actions.some((a) => a.includes("<IconPlus")))
    .map(({ file }) => file);

  test("draws its add button with PageAddButton, not by hand", () => {
    expect(handDrawn.filter((file) => !NOT_YET.includes(file))).toEqual([]);
  });

  test("the pages not yet moved are still listed for a reason", () => {
    // A page taken off by its own change takes its entry off with it.
    expect(NOT_YET.filter((file) => !handDrawn.includes(file))).toEqual([]);
  });

  test("the list pages each put PageAddButton, or a button made from it, in their header", () => {
    const LIST_PAGES: Record<string, RegExp> = {
      "routes/_authed/_app/bots.index.tsx": /<PageAddButton/,
      "components/skills/skills-settings-page.tsx": /<PageAddButton/,
      "components/manage/skills-page.tsx": /<PageAddButton/,
      "routes/_authed/_app/memory.tsx": /<RememberFact \/>/,
      "components/vault/vault-page.tsx": /<PageAddButton/,
      "components/teams/teams-page.tsx": /<PageAddButton/,
      "components/manage/credentials-page.tsx": /<PageAddButton/,
      "components/settings/api-keys.tsx": /<PageAddButton/,
      "routes/_authed/admin/boundaries.tsx": /<PageAddButton/,
      "routes/_authed/admin/identity-providers.tsx": /<PageAddButton/,
      "components/manage/plugins-list-page.tsx": /<PageAddButton/,
      "routes/_authed/_app/bots.$agentId.routines.tsx": /<NewRoutineButton/,
      "components/routines/routines-connection-page.tsx": /<NewRoutineButton/,
    };
    const missing = Object.entries(LIST_PAGES)
      .filter(([file, button]) => {
        const page = pages.find((one) => one.file === file);
        return !page?.actions.some((action) => button.test(action));
      })
      .map(([file]) => file);
    expect(missing).toEqual([]);
    // And the two buttons made from it draw it on a title row.
    for (const file of [
      "components/memory/memories.tsx",
      "components/routines/new-routine-button.tsx",
    ])
      expect(readFileSync(join(SRC, file), "utf8")).toContain("<PageAddButton");
  });
});
