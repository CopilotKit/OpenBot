/**
 * A Bot's text on the phone is held to the server's own limits, the ones the API says (api/openapi/bots.yaml) and
 * the web app holds it to, read from one place (shared/bot-text.ts, through the phone's copy).
 *
 * Seen in the 1.5 sweep: the phone held What it does and Instructions to 1000 characters after the web app and the
 * server took 5000, so a Bot whose description was written on the web couldn't be renamed on the phone.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import * as shared from "../../shared/bot-text";
import type { Bot } from "../src/api/generated/model";
import { checkSetup, setupDraftOf, setupRequest } from "../src/bot-settings";
import {
  BOT_TEXT_MOST,
  BOT_TEXT_WORDS,
  type BotTextField,
  characterCount,
} from "../src/shared-copy/bot-text";

type Schema = { minLength?: number; maxLength?: number };

const schemas = parse(
  readFileSync(
    join(import.meta.dir, "..", "..", "api", "openapi", "bots.yaml"),
    "utf8",
  ),
).components.schemas as Record<string, Schema>;

const SPEC_NAMES: Record<BotTextField, string> = {
  name: "BotName",
  title: "BotTitle",
  roleDescription: "BotRoleDescription",
  instructions: "BotInstructions",
};

const FIELDS = Object.keys(SPEC_NAMES) as BotTextField[];

const bot = (change: Partial<Bot> = {}): Bot => ({
  id: "b1",
  name: "Ada",
  title: "Research",
  roleDescription: "Reads the news.",
  avatarSeed: "b1",
  visibility: "private",
  hidden: false,
  pinned: false,
  systemOwned: false,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  canManage: true,
  mine: true,
  assignedToMe: false,
  builtIn: true,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  isolationActive: false,
  isolationOffReason: null,
  ...change,
});

/** A form with every field filled in and within its limit, and one field set to `text`. */
const formWith = (field: BotTextField, text: string) => ({
  name: "Ada",
  title: "Research",
  roleDescription: "Reads the news.",
  instructions: "Be brief.",
  [field]: text,
});

test("each limit is the API's, and only the title may be empty", () => {
  for (const field of FIELDS) {
    const schema = schemas[SPEC_NAMES[field]];
    expect(schema?.maxLength).toBe(BOT_TEXT_MOST[field]);
    expect(schema?.minLength).toBe(field === "title" ? undefined : 1);
  }
  // The phone reads the same limits and words as the web app.
  expect(BOT_TEXT_MOST).toEqual(shared.BOT_TEXT_MOST);
  expect(BOT_TEXT_WORDS).toEqual(shared.BOT_TEXT_WORDS);
});

test("each field takes exactly its limit once trimmed and refuses one more, in the web app's words", () => {
  for (const field of FIELDS) {
    const most = BOT_TEXT_MOST[field];
    expect(checkSetup(formWith(field, "a".repeat(most)))).toEqual({});
    expect(checkSetup(formWith(field, `  ${"a".repeat(most)}\n`))).toEqual({});
    expect(checkSetup(formWith(field, "a".repeat(most + 1)))).toEqual({
      [field]: BOT_TEXT_WORDS[field].tooLong,
    });
  }
  expect(BOT_TEXT_WORDS.roleDescription.tooLong).toBe(
    "What it does must be 5000 characters or fewer.",
  );
});

test("characters are counted as the server counts them: an emoji is one", () => {
  expect(characterCount("🤖")).toBe(1);
  expect(characterCount("👩🏽‍💻")).toBe(4);
  for (const field of FIELDS) {
    const most = BOT_TEXT_MOST[field];
    expect(checkSetup(formWith(field, "🤖".repeat(most)))).toEqual({});
    expect(checkSetup(formWith(field, "🤖".repeat(most + 1)))[field]).toBe(
      BOT_TEXT_WORDS[field].tooLong,
    );
  }
});

test("a Bot written on the web to 5000 characters is renamed on the phone, its text sent back whole", () => {
  // As the server keeps it: trimmed.
  const written = `${"Check every receipt. ".repeat(250).slice(0, 4999)}.`;
  expect(written).toHaveLength(5000);
  const stored = bot({ roleDescription: written, instructions: written });
  const opened = setupDraftOf(stored);
  // A server that takes partial changes: only the name.
  expect(
    setupRequest(
      stored,
      { ...opened, name: "Grace" },
      { opened, partial: true },
    ),
  ).toEqual({ errors: {}, request: { name: "Grace" } });
  // An older server takes every field: what it does goes back exactly as it was written, never cut.
  const whole = setupRequest(stored, { ...opened, name: "Grace" }, { opened });
  expect(whole.errors).toEqual({});
  expect(whole.request?.roleDescription).toBe(written);
  // 1001 characters, the case the old limit refused.
  const longer = bot({ roleDescription: written.slice(0, 1001) });
  expect(
    setupRequest(longer, { ...setupDraftOf(longer), name: "Grace" }).errors,
  ).toEqual({});
});
