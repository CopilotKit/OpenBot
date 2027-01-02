import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { CHECK_EXTRACT_SLUG } from "@/lib/checks/proposal";

/**
 * The app offers check-extraction tools only to a Bot holding CHECK_EXTRACT_SLUG, and the fintech
 * package is what ships that skill. Rename one without the other and the feature silently stops.
 */

const packageDir = fileURLToPath(
  new URL("../../examples/fintech", import.meta.url),
);

const shipped = parse(readFileSync(`${packageDir}/skills.yaml`, "utf8")) as {
  skills: { slug: string; title: string; instructions: string }[];
};

const catalog = parse(
  readFileSync(`${packageDir}/catalog/check-ledger.yaml`, "utf8"),
) as { skills?: string[] };

describe("the shipped package and the app agree on check extraction", () => {
  test("the package ships a skill under the slug the app gates on", () => {
    const slugs = shipped.skills.map((skill) => skill.slug);
    expect(slugs).toContain(CHECK_EXTRACT_SLUG);
  });

  test("the Check Ledger catalog coworker grants that skill", () => {
    expect(catalog.skills ?? []).toContain(CHECK_EXTRACT_SLUG);
  });

  test("its instruction reaches validate and review before any spreadsheet write", () => {
    const skill = shipped.skills.find(
      (candidate) => candidate.slug === CHECK_EXTRACT_SLUG,
    );
    expect(skill?.instructions).toContain("validate_check_extraction");
    expect(skill?.instructions).toContain("review_check_extraction");
    expect(skill?.instructions).toContain("computer_send_file");
    expect(skill?.instructions.toLowerCase()).toContain("never invent");
  });
});
