/**
 * WHAT NEW BOT DOES ONCE THE BOT EXISTS, as the web app's does (app/src/components/bots/bot-maker.tsx, `settle`): the
 * apps the person turned on are given to it, and the template's skills are put on it. Neither is a failed create: the
 * Bot is there either way, and the person is told what didn't land.
 *
 * - Each app turned on is given (giveBotApp), tried again while its failure may pass, with the same Idempotency-Key, so
 *   a give that did land is answered as a repeat and never done twice (app/src/lib/agents/new-bot.ts
 *   `giveNewBotApps`). One refused holds up none of the others.
 * - Each of the template's skills is saved as the person's own (replaceSkill) where shared/template-skills.ts places it,
 *   never over another skill, and granted to the Bot (replaceBotGrant), one after another, as the web app's
 *   `offerTemplateSkills` does.
 */
import * as Crypto from "expo-crypto";
import { ApiError, everyPage, ORGANIZATION_ID } from "./api";
import {
  giveBotApp,
  replaceBotGrant,
} from "./api/generated/bot-grants/bot-grants";
import { listSkills, replaceSkill } from "./api/generated/skills/skills";
import type { BotTemplateSkill } from "./shared-copy/bot-templates";
import { APP_CHOICE_TRIES } from "./shared-copy/new-bot";
import { fullJitter } from "./shared-copy/retry-wait";
import {
  placeTemplateSkill,
  type TemplateSkillPlace,
} from "./shared-copy/template-skills";

/** The ceiling of the first wait between tries: it doubles each time. */
const FIRST_CEILING_MS = 1000;
/** The longest a server's Retry-After is waited out. */
const LONGEST_RETRY_AFTER_MS = 60_000;

/**
 * Whether a failed request may succeed sent again unchanged, as the web app's `mayPass` (app/src/lib/api/may-pass.ts,
 * held to it by tests/with-packages/new-bot-retry-parity.check.ts): no answer, a timeout, too many requests, any
 * server error, or a refusal OpenBot itself marks `retryable` (the same request's first try still running). Never any
 * other refusal.
 */
export function mayPass(error: unknown): boolean {
  if (error instanceof TypeError) return true;
  if (!(error instanceof ApiError)) return false;
  return (
    error.status === 408 ||
    error.status === 429 ||
    (error.status >= 500 && error.status <= 599) ||
    error.retryable
  );
}

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Send, and again while the failure may pass, up to `tries` in all. */
async function sendRetrying<T>(send: () => Promise<T>, tries: number) {
  for (let failed = 0; ; ) {
    try {
      return await send();
    } catch (error) {
      failed += 1;
      if (failed >= tries || !mayPass(error)) throw error;
      const backoff = fullJitter(FIRST_CEILING_MS * 2 ** (failed - 1));
      const asked = error instanceof ApiError ? error.retryAfterMs : undefined;
      await pause(
        asked === undefined
          ? backoff
          : Math.max(backoff, Math.min(asked, LONGEST_RETRY_AFTER_MS)),
      );
    }
  }
}

/** The apps the person turned on, given to the new Bot. Says which weren't. */
export async function giveNewBotApps(
  botId: string,
  apps: readonly string[],
): Promise<{ notGiven: string[] }> {
  const results = await Promise.allSettled(
    apps.map((app) => {
      const key = Crypto.randomUUID();
      return sendRetrying(
        () =>
          giveBotApp(ORGANIZATION_ID, botId, app, undefined, {
            headers: { "Idempotency-Key": key },
          }),
        APP_CHOICE_TRIES,
      );
    }),
  );
  return {
    notGiven: apps.filter((_, index) => results[index]?.status === "rejected"),
  };
}

/** The server refused a skill's save because its slug is a skill this person can't see. */
function slugHeldElsewhere(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    error.status === 403 &&
    error.code === "PERMISSION_DENIED"
  );
}

/**
 * A template's skills on a Bot just made from it, each on its own: a refusal leaves the others and the Bot as they
 * are. Says where each offered one went.
 */
export async function offerTemplateSkills(
  botId: string,
  skills: readonly BotTemplateSkill[],
): Promise<TemplateSkillPlace[]> {
  if (skills.length === 0) return [];
  // Read now: a slug taken since the form opened must not be written over.
  const known = await everyPage(
    (page) => listSkills(ORGANIZATION_ID, page),
    (page) => page.skills,
  );
  const taken = new Set<string>();
  const offered: TemplateSkillPlace[] = [];
  // One after another, so two of a template's skills never reach for the same free slug.
  for (const skill of skills) {
    try {
      const place = await saveTemplateSkill(known, skill, taken);
      if (!place) continue;
      await replaceBotGrant(ORGANIZATION_ID, botId, `skill:${place.slug}`, {});
      offered.push(place);
    } catch {
      // Left off this Bot; the others go on. Its Skills page offers every skill the person has.
    }
  }
  return offered;
}

/** Save a template's skill where it goes, moving past slugs the server says are somebody else's. */
async function saveTemplateSkill(
  known: Parameters<typeof placeTemplateSkill>[0],
  skill: BotTemplateSkill,
  taken: Set<string>,
): Promise<TemplateSkillPlace | undefined> {
  for (;;) {
    const place = placeTemplateSkill(known, skill, taken);
    if (!place) return undefined;
    taken.add(place.slug);
    if (place.reused) return place;
    try {
      await replaceSkill(ORGANIZATION_ID, place.slug, {
        title: skill.title,
        summary: skill.summary,
        instructions: skill.instructions,
        tools: [],
        forEveryone: false,
      });
      return place;
    } catch (error) {
      if (!slugHeldElsewhere(error)) throw error;
    }
  }
}
