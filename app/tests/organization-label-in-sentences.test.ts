import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";

// Reads the app's source tree, which a loaded machine can take past bun's default of 5 seconds.
setDefaultTimeout(15_000);

/**
 * THE LABEL "PERSONAL" NAMES A PLACE IN A LIST OR A HEADING, NEVER INSIDE A SENTENCE.
 *
 * A person's own organization is labelled "Personal" wherever it is listed (`organizationLabel`,
 * read through `useCurrentOrganizationName`). When that label came in, every sentence that read the
 * same hook started to say "Everyone in Personal can find and use it", "you're the only member of
 * Personal", "Instructions for Personal", "You're in Personal". A sentence reads the organization as
 * a sentence says it (`organizationInWords`, `useCurrentOrganizationInWords`): "your Personal
 * organization", or the name the person gave it.
 *
 * Two checks over the app's source. The label is read only by the files listed here, each with the
 * list or heading it names; a new reader is a choice to make, and this fails until it is made. And no
 * template in the app puts the label straight after a word, as a sentence would. The tests are held
 * to the same: a test that builds a sentence's expected text with the label pins the slip as right,
 * as the plan test's "Covers everyone in Personal" did.
 */
const ROOT = join(import.meta.dir, "..", "src");

/** Each file that reads the label, and where it shows it. */
const LABEL_READERS: Record<string, string> = {
  "lib/organizations/label.ts": "defines it",
  "lib/organizations/queries.ts": "the hook that reads it",
  "components/organizations/organization-menu.tsx":
    "the menu's rows and heading",
  "components/organizations/organization-settings-page.tsx":
    "the page's heading and its Name row",
  "components/settings-frame/switch-organization-page.tsx":
    "Switch organization's list and its section heading",
  "components/settings-frame/general-rows.tsx": "Settings' section heading",
  "components/settings-frame/settings-nav.tsx": "Settings' sidebar entry",
  "components/redesign-shell/bot-rail/rail-footer.tsx":
    "the account panel's organization line",
  "components/app-sidebar/account-label.tsx": "the account button's line",
  "components/auth/company-sign-in-page.tsx":
    "the list of organizations to switch to",
  "components/onboarding/about-step.tsx":
    "the setup recap's organization line, as the person types it",
  "components/onboarding/use-setup-activity.ts":
    "the setup recap's organization row (its sentence reads the words)",
  "components/approvals/team-settings.tsx":
    "the organization's approval settings heading",
  // Learning is off in OpenBot until David turns it on, and its page is left as it is. Its
  // sentences ("Bots in … learn") still take the label.
  "routes/_authed/admin/learning.tsx": "left as it is while Learning is off",
};

function sources(): string[] {
  return [...new Glob("**/*.{ts,tsx}").scanSync({ cwd: ROOT })]
    .filter((path) => !path.includes("/generated/"))
    .sort();
}

const READS_THE_LABEL = /\b(?:organizationLabel|useCurrentOrganizationName)\(/;

/** A template that puts the label straight after a word: `in ${organizationLabel(…)}`. */
const LABEL_IN_A_TEMPLATE =
  /\b[A-Za-z]+[  ]\$\{\s*(?:organizationLabel\(|useCurrentOrganizationName\()/;

/** JSX text that does the same: `Open {organizationLabel(member)}`. */
const LABEL_IN_JSX_TEXT = /\b[A-Za-z]+ \{\s*organizationLabel\(/;

/** A string joined to the label after a word: `"Covers everyone in " + organizationLabel(…)`. */
const LABEL_JOINED = /\b[A-Za-z]+ ["'`]\s*\+\s*organizationLabel\(/;

/**
 * The tests' own sources: a test that builds a sentence's expected text reads `organizationInWords`,
 * as the screen does. One built with the label pins the slip ("Covers everyone in Personal") as
 * right. This file names the patterns it looks for, so it is left out.
 */
const TESTS = join(import.meta.dir);
const THIS_FILE = "organization-label-in-sentences.test.ts";

function testSources(): string[] {
  return [...new Glob("**/*.{ts,tsx}").scanSync({ cwd: TESTS })]
    .filter((path) => path !== THIS_FILE)
    .sort();
}

describe("the organization's label in a sentence", () => {
  test("only the listed files read the label, each for a list or a heading", () => {
    const all = sources();
    // The scan reaches the app: the label's own file and a screen.
    expect(all).toContain("lib/organizations/label.ts");
    expect(all).toContain("components/bot-profile/sharing.tsx");
    const readers = all.filter((path) =>
      READS_THE_LABEL.test(readFileSync(join(ROOT, path), "utf8")),
    );
    expect(readers).toEqual(Object.keys(LABEL_READERS).sort());
  });

  test("no template or JSX text puts the label after a word", () => {
    const saying = sources().filter((path) => {
      const text = readFileSync(join(ROOT, path), "utf8");
      return LABEL_IN_A_TEMPLATE.test(text) || LABEL_IN_JSX_TEXT.test(text);
    });
    expect(saying).toEqual([]);
  });

  test("no test builds a sentence's expected text with the label", () => {
    const all = testSources();
    // The scan reaches the tests: the plan test that once built "Covers everyone in Personal".
    expect(all).toContain("plan-free-trial.test.tsx");
    const building = all.filter((path) => {
      const text = readFileSync(join(TESTS, path), "utf8");
      return LABEL_IN_A_TEMPLATE.test(text) || LABEL_JOINED.test(text);
    });
    expect(building).toEqual([]);
  });

  test("the patterns catch the sentences that shipped", () => {
    for (const line of [
      // As accept-invite's title was written: `You're in ${organizationLabel(member)}`.
      ["title={`You're in $", "{organizationLabel(member)}`}"].join(""),
      "Open {organizationLabel(member)}",
      // As the plan test built its expected text.
      [
        "`Covers everyone in $",
        "{organizationLabel({ personal: true })}`",
      ].join(""),
      '"Covers everyone in " + organizationLabel(own)',
    ])
      expect(
        LABEL_IN_A_TEMPLATE.test(line) ||
          LABEL_IN_JSX_TEXT.test(line) ||
          LABEL_JOINED.test(line),
      ).toBe(true);
    // A label on its own is not a sentence.
    expect(
      LABEL_IN_A_TEMPLATE.test("{organizationLabel(organization)}") ||
        LABEL_IN_JSX_TEXT.test("{organizationLabel(organization)}"),
    ).toBe(false);
  });
});
