/**
 * A skill's form on the phone (src/skill-form.ts) takes and refuses what the web app's form takes and refuses
 * (app/src/lib/skills/form.ts), whose limits are the server's, and a change to a skill sends the same fields the web
 * app's sends. Read against the web app's own schema and `skillChange`.
 */
import { expect, test } from "bun:test";
import { skillChange, skillFormSchema } from "../../app/src/lib/skills/form";
import { type SkillForm, skillRequest } from "../src/skill-form";

const STANDUP: SkillForm = {
  slug: "daily-standup",
  title: "Daily standup",
  summary: "Sum up yesterday's work and today's plan.",
  instructions:
    "Read my calendar and the team's tickets, then write three lines: done, doing, blocked.",
};

/** Forms people fill in: good ones, and each limit the server holds them to. */
const FORMS: [string, SkillForm][] = [
  ["a good skill", STANDUP],
  ["no summary, which is optional", { ...STANDUP, summary: "" }],
  [
    "spaces round every field",
    { ...STANDUP, slug: " daily-standup ", title: "  Daily standup  " },
  ],
  ["a two-letter command", { ...STANDUP, slug: "qa" }],
  ["a forty-letter command", { ...STANDUP, slug: "a".repeat(40) }],
  ["a forty-one-letter command", { ...STANDUP, slug: "a".repeat(41) }],
  ["a one-letter command", { ...STANDUP, slug: "q" }],
  ["a capital in the command", { ...STANDUP, slug: "Daily-standup" }],
  ["a command ending in a hyphen", { ...STANDUP, slug: "daily-" }],
  ["a command starting with a hyphen", { ...STANDUP, slug: "-daily" }],
  ["a space in the command", { ...STANDUP, slug: "daily standup" }],
  ["no command", { ...STANDUP, slug: "" }],
  ["no name", { ...STANDUP, title: "   " }],
  ["a 120-character name", { ...STANDUP, title: "N".repeat(120) }],
  ["a 121-character name", { ...STANDUP, title: "N".repeat(121) }],
  ["a 200-character summary", { ...STANDUP, summary: "s".repeat(200) }],
  ["a 201-character summary", { ...STANDUP, summary: "s".repeat(201) }],
  ["no instructions", { ...STANDUP, instructions: "\n  \n" }],
];

test("a new skill's form is taken or refused as the web app's is", () => {
  for (const [said, form] of FORMS) {
    const phone = skillRequest(form, { creating: true });
    const web = skillFormSchema.safeParse({ ...form, tools: [] });
    expect([said, !("error" in phone)]).toEqual([said, web.success]);
  }
});

test("a change to a skill sends only what the person changed, as the web app's does", () => {
  const opened = STANDUP;
  const changes: [string, SkillForm][] = [
    ["nothing", STANDUP],
    [
      "a space typed and taken out again",
      { ...STANDUP, title: "Daily standup " },
    ],
    ["the name", { ...STANDUP, title: "Morning standup" }],
    ["the summary cleared", { ...STANDUP, summary: "" }],
    [
      "the instructions and the name",
      {
        ...STANDUP,
        title: "Standup",
        instructions: "Write done, doing, blocked.",
      },
    ],
  ];
  for (const [said, now] of changes) {
    const phone = skillRequest(now, { creating: false, opened, partial: true });
    if (!("change" in phone)) throw new Error(`${said}: no change was made.`);
    expect([said, phone.change]).toEqual([
      said,
      skillChange({ ...opened, tools: [] }, { ...now, tools: [] }),
    ]);
  }
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("a refused form says why in the web app's words", () => {
  for (const [, form] of FORMS) {
    const phone = skillRequest(form, { creating: true });
    const web = skillFormSchema.safeParse({ ...form, tools: [] });
    if (web.success) continue;
    expect("error" in phone ? phone.error : null).toBe(
      web.error.issues[0]?.message ?? null,
    );
  }
});
