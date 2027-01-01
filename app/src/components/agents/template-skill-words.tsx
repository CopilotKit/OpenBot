import { Fragment } from "react";
import type { TemplateSkillPlace } from "@/lib/skills/mutations";

/*
 * How a template's skills are named to the person, for both New Bot surfaces: today's sheet
 * (new-bot-sheet.tsx) and the new design's dialog (bots/bot-maker.tsx).
 */

/** A template skill that went on under another slug than the template's own. */
export function moved(place: TemplateSkillPlace): boolean {
  return place.slug !== place.wanted;
}

/**
 * A skill's command as a person types it, on one line: a narrow column broke `/whats-changed` at
 * its hyphen, and half a command reads as two words.
 */
function Command({ slug }: { slug: string }) {
  return <span className="whitespace-nowrap">/{slug}</span>;
}

/** `/a`, `/a, /b` or, with `and`, `/a and /b`, `/a, /b and /c`. */
export function commandList(slugs: readonly string[], last: ", " | " and ") {
  return slugs.map((slug, index) => (
    <Fragment key={slug}>
      {index === 0 ? null : index === slugs.length - 1 ? last : ", "}
      <Command slug={slug} />
    </Fragment>
  ));
}

/** What the skills that took another slug are called on this Bot, one sentence each. */
export function movedWords(places: readonly TemplateSkillPlace[]) {
  return places.filter(moved).map((place) => (
    <Fragment key={place.wanted}>
      {" "}
      <Command slug={place.wanted} /> is taken, so this Bot's is{" "}
      <Command slug={place.slug} />.
    </Fragment>
  ));
}
