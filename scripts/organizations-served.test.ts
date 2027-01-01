/**
 * Every fake server in the web app's tests answers the person's organizations through one helper,
 * app/tests/organizations-served.ts, never by hand.
 *
 * The app learns which organization it works in from that list (`GET /api/v2/people/me/organizations`,
 * `ownOrganizations` in app/src/lib/organizations/queries.ts), and follows the one marked active. A
 * fake that answered it by hand answered 404 (an OpenBot that keeps one organization, `default`), or
 * marked no organization or the wrong one active: the app moved the window, cleared what it knew, and
 * every request after went to an organization the test doesn't serve. The test then passed or failed
 * by accident (learning-offered.test.tsx did, 1 January 2027). The helper answers as the server does,
 * in the generated types, and checks every request the fake is given, so a window that moves fails
 * the test that let it.
 *
 * This holds it: no file under app/tests writes that answer itself. It may name the address only
 * through the helper's `MY_ORGANIZATIONS_PATH` (to refuse it, or to assert it was asked), never build
 * the page from the generated schema or mock, and never write a page of organizations by hand. The
 * files that still do are listed, each with why; the list only shrinks.
 */

import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// It runs git to list the tracked files; that takes well under a second.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const HELPER = "app/tests/organizations-served.ts";

/**
 * A fake answering the person's organizations by hand: the address written out in a string (not the
 * helper's constant), the generated schema or mock built into an answer, the generated msw handler
 * given anything but the helper's page, or a page of organizations written out (`organizations:
 * [...]` with the page's `nextCursor`; the app's own cache, seeded by `setQueryData`, holds a
 * `currentId` instead). The page rule catches an answer whatever its address is built from, such
 * as `${PEOPLE}/organizations`.
 */
export const HAND_ROLLED = new RegExp(
  [
    String.raw`["'\x60][^"'\x60\n]*people/me/organizations`,
    String.raw`\bListOrganizationsResponse\b`,
    String.raw`\bgetListOrganizationsResponseMock\b`,
    String.raw`\bgetListOrganizationsMockHandler\((?!\s*\(\)\s*=>\s*[\w.]+\.page\(\)\s*\))`,
    String.raw`\borganizations:\s*\[[^\]]*\](?![^}]*\bcurrentId\b)[^}]*\bnextCursor\b`,
  ].join("|"),
);

/** The web app's test code, the helper aside. */
function appTests(): string[] {
  const listed = Bun.spawnSync(
    ["git", "ls-files", "-z", "--", "app/tests/*.ts", "app/tests/*.tsx"],
    { cwd: ROOT },
  );
  return listed.stdout
    .toString()
    .split("\0")
    .filter(Boolean)
    .filter((file) => file !== HELPER);
}

export function handRolled(): string[] {
  return appTests().filter((file) =>
    HAND_ROLLED.test(readFileSync(join(ROOT, file), "utf8")),
  );
}

/**
 * The files that still answer the list themselves, each because the list is what it tests. Never
 * add to it: a new fake answers through the helper.
 */
const BACKLOG = new Map<string, string>([
  [
    "app/tests/desktop-connected-organization.test.ts",
    "the list's answer to a desktop token that names an organization, per request header, is the subject",
  ],
  [
    "app/tests/organizations-retry.test.ts",
    "how often the app asks the list again when it fails is the subject; it answers nothing else",
  ],
  [
    "app/tests/organizations.test.tsx",
    "the list itself is the subject: not served, signed out, held, created into, its canCreate changing",
  ],
]);

describe("every fake answers the person's organizations through organizations-served.ts", () => {
  test("there is test code to read", () => {
    expect(appTests().length).toBeGreaterThan(100);
  });

  test("no file outside the backlog answers the list by hand", () => {
    expect(handRolled().filter((file) => !BACKLOG.has(file))).toEqual([]);
  });

  test("the backlog only shrinks: a file moved onto the helper leaves it", () => {
    const rolling = new Set(handRolled());
    expect([...BACKLOG.keys()].filter((file) => !rolling.has(file))).toEqual(
      [],
    );
  });

  test("the rule catches the answers tests have written, and lets the helper's users be", () => {
    for (const code of [
      '    if (path === "/api/v2/people/me/organizations")',
      '  http.get("*/api/v2/people/me/organizations", () =>',
      "      ListOrganizationsResponse.parse({",
      "    getListOrganizationsMockHandler({",
      '      return Response.json({\n        organizations: [{ id: "default", active: true }],\n        canCreate: true,\n        nextCursor: null,\n      });',
      '  if (path === PEOPLE + "/organizations")\n    return Response.json({\n      organizations: [\n        { id: "default", role: "admin" },\n      ],\n      canCreate: false,\n      nextCursor: null,\n    });',
    ]) {
      expect(HAND_ROLLED.test(code)).toBe(true);
    }
    for (const code of [
      "  const listed = ORGANIZATIONS.answer(input, init);",
      "  if (path === MY_ORGANIZATIONS_PATH && outside) return problem(401);",
      "    getListOrganizationsMockHandler(() => MINE.page()),",
      "  expect(requests).toContain(GET + MY_ORGANIZATIONS_PATH);",
      " * The list (GET /api/v2/people/me/organizations) answers as the server does.",
      '  queryClient.setQueryData(organizationKeys.mine(), {\n    organizations: [],\n    canCreate: false,\n    currentId: "default",\n  });',
      '  queryClient.setQueryData(organizationKeys.mine(), {\n    organizations: [{ id: "default" }],\n    canCreate: true,\n    nextCursor: null,\n    currentId: "default",\n  });',
      "    return Response.json({ members: [], nextCursor: null });",
    ]) {
      expect(HAND_ROLLED.test(code)).toBe(false);
    }
  });
});
