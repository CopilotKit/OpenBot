/**
 * The types of ./tool-name.js, the phone's copy of `readToolName` in shared/tool-name.ts and of
 * `researchRoleOfToolName` in shared/research.ts (scripts/generate-mobile-shared.ts).
 */

/** A tool call's name in words. */
export type ToolName = {
  /** What was done, for the line itself. */
  label: string;
  /** Which app it was done with, muted beside the label. Absent for anything that is not an app's tool. */
  detail?: string;
};

/**
 * `given`, a tool call's name as the Bot's run names it, in words: what is being done while `running`
 * ("Searching the web"), and what was done once it is over ("Searched the web").
 */
export function readToolName(given: string, running?: boolean): ToolName;

/**
 * The research a tool call does, from its name as a run names it (`mcp__<server>__<tool>`): searching the web,
 * reading pages, or neither.
 */
export function researchRoleOfToolName(name: string): "search" | "fetch" | null;
