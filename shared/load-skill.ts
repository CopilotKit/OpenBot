/**
 * The tool a Bot loads one of its skills with: the skill's instructions, when its task matches.
 *
 * Every Bot holds it, built-in or connected over AG-UI, and its description lists every skill the
 * Bot can use by name and description, as Claude Code's Skill tool and ChatGPT's skills do: the
 * list up front, the body read when the skill is used (code.claude.com/docs/en/skills;
 * developers.openai.com/codex/skills, read 14 Dec 2026). In OpenBot's own namespace, so it never
 * clashes with a tool a connected Bot's framework already has (`tests/own-tool-namespace.test.ts`).
 *
 * On its own, so naming it imports nothing else.
 */
export const LOAD_SKILL_TOOL = "openbot_load_skill";
