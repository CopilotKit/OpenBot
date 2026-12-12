/**
 * Where the API and the docs say when the morning brief comes, they say it starts within half an hour
 * after the person's set time, at the same minute every day, never at the time itself.
 *
 * FOUND IN THE MORNING BRIEF SPREAD (11 Dec 2026). The server began starting each person's brief at a
 * fixed minute of their own, 0 to 29 minutes after the time they set, so briefs set for one time don't
 * all start together. The spec still said "the local time it briefs at" and the docs "on weekdays at
 * 8:00 your time", so a client or a person reading them expected the brief on the minute. Red before
 * the spec and the docs said the window; green after. Settings rows keep showing the time the person
 * chose, as Claude Code Desktop's scheduled tasks show theirs and explain their delay in the docs.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

const ROOT = join(import.meta.dir, "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const words = (text: unknown) => String(text ?? "").replace(/\s+/g, " ");

const WINDOW = "within half an hour after";
const SAME_MINUTE = "same minute every day";

// biome-ignore lint/suspicious/noExplicitAny: the bundled spec, read by path as a client reads it.
const spec: any = parse(read("api/openapi.yaml"));
const schemas = spec.components.schemas;
const settingsPath =
  spec.paths[
    "/api/v2/organizations/{organizationId}/people/{personId}/morning-brief"
  ];

describe("when the morning brief comes", () => {
  test("every API description of the brief's time says the window, as clients read it", () => {
    const said = {
      getMorningBriefSettings: words(settingsPath.get.description),
      "MorningBriefSettings.time": words(
        schemas.MorningBriefSettings.properties.time.description,
      ),
      "MorningBriefSettings.nextAt": words(
        schemas.MorningBriefSettings.properties.nextAt.description,
      ),
      "UpdateMorningBriefSettingsRequest.time": words(
        schemas.UpdateMorningBriefSettingsRequest.properties.time.description,
      ),
    };
    for (const [where, description] of Object.entries(said)) {
      const missing = [WINDOW, SAME_MINUTE].filter(
        (phrase) => !description.includes(phrase),
      );
      expect({ where, missing }).toEqual({ where, missing: [] });
    }
    // The old promise of the exact minute is gone.
    expect(words(read("api/openapi/tasks.yaml"))).not.toContain(
      "The local time it briefs at",
    );
  });

  test("the docs' morning brief section says the window, not the exact time", () => {
    const docs = words(read("docs/proactivity.md"));
    const section = docs.slice(docs.indexOf("## Your morning brief"));
    const opening = section.slice(0, section.indexOf('"Your time"'));
    expect(opening).toContain(`${WINDOW} 8:00 your time`);
    expect(opening).toContain("same minute every day");
    expect(opening).not.toMatch(/On weekdays at \d{1,2}:\d{2}/);
  });
});
