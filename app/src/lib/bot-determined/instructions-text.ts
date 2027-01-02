import { useQuery } from "@tanstack/react-query";
import type { AgentProfile } from "@/lib/agents/queries";
import { ClientError } from "@/lib/client";
import { botAdminQueryOptions } from "@/lib/deployment/queries";
import { readSettled } from "@/lib/settled-read";
import { botDeterminedQueryOptions } from "./queries";

/**
 * Where a Bot keeps what it is told, and so where a change to it goes:
 * - `file`: its INSTRUCTIONS.md, where Bot Admin is offered and somebody has edited it
 *   (replaceBotInstructions). Unedited, the file only shows what the Bot runs on.
 * - `own`: instructions of its own, kept apart from What it does (updateBot's `ownInstructions`):
 *   the starter Bot's, a copy of it, or any Bot whose instructions were changed apart.
 * - `description`: it runs on What it does, as New Bot makes a Bot (updateBot's `roleDescription`).
 */
export type InstructionsHome = "file" | "own" | "description";

/**
 * A Bot's instructions of its own, kept apart from What it does: `ownInstructions`, which the server
 * sends to whoever may change the Bot, else the starter Bot's `instructions` (a server older than
 * `ownInstructions`). Undefined for a Bot that runs on What it does.
 */
export function ownInstructionsOf(agent: AgentProfile): string | undefined {
  if (typeof agent.ownInstructions === "string") return agent.ownInstructions;
  if (typeof agent.instructions === "string") return agent.instructions;
  return undefined;
}

/**
 * What a Bot is told, by one rule for every screen that shows or changes it (Bot Admin's Instructions
 * card, Bot settings' Setup, Edit setup, Duplicate Bot): its INSTRUCTIONS.md where Bot Admin is
 * offered and somebody has edited it, else its instructions of its own, else What it does. `home` says
 * which, so a change goes there. `known` is false until Bot Admin's answer and, where it is offered,
 * the Bot's INSTRUCTIONS.md have arrived, so a screen never fills in, or acts on, What it does in
 * place of instructions that are still on their way. A refused read of the file (an older server, Bot
 * Admin turned off) falls back to the next in line. `text` is trimmed, and "" when nothing is known.
 *
 * Kept apart from the description, as the leaders keep them: a GPT's Configure has a Description and
 * its Instructions (help.openai.com 8554397), a Gem is edited by its instructions
 * (support.google.com/gemini 15146780), and a Claude project has instructions of its own, set apart
 * from its name and description (support.claude.com 9519177). Read 1 Jan 2027.
 */
export function useBotInstructionsText(agent: AgentProfile | undefined): {
  text: string;
  home: InstructionsHome;
  known: boolean;
} {
  const botAdmin = useQuery({
    ...botAdminQueryOptions(),
    enabled: agent !== undefined && botAdminQueryOptions().enabled !== false,
  });
  const offered = botAdmin.data === true;
  const file = useQuery({
    ...botDeterminedQueryOptions(agent?.id ?? ""),
    enabled: agent !== undefined && offered,
    retry: false,
  });
  if (!agent) return { text: "", home: "description", known: true };
  // Known once answered or failed, and kept so while either is read again (lib/settled-read.ts).
  const known =
    (readSettled(botAdmin) || !botAdmin.isEnabled) &&
    (!offered || readSettled(file));
  const kept = offered ? file.data?.instructions : undefined;
  /*
   * Only an edited INSTRUCTIONS.md is what the Bot follows. Wherever Bot Admin is offered, every Bot
   * that runs inside OpenBot has one (`supported`), showing what it runs on until somebody edits it,
   * and nothing is stored until then. Found on staging, 2 Jan 2027: taking any supported file for one
   * that had taken over hid Edit setup's Instructions on every Bot in an organization with Bot Admin.
   */
  if (kept?.supported === true && kept.edited)
    return { text: kept.text.trim(), home: "file", known };
  const own = ownInstructionsOf(agent);
  if (own !== undefined) return { text: own.trim(), home: "own", known };
  return { text: agent.roleDescription.trim(), home: "description", known };
}

/** The server's refusal of `ownInstructions` for a Bot that keeps its instructions elsewhere. */
export const INSTRUCTIONS_UNSUPPORTED = "BOT_INSTRUCTIONS_UNSUPPORTED";

/** Said on the Instructions field when the server refuses it (the Chief of Staff's, say). */
export const INSTRUCTIONS_ELSEWHERE_SAID =
  "This Bot keeps its instructions on its own screen. Change them there.";

/** Whether a refused change was refused because the Bot keeps its instructions elsewhere. */
export function instructionsElsewhere(error: unknown): boolean {
  return (
    error instanceof ClientError &&
    error.status === 409 &&
    error.code === INSTRUCTIONS_UNSUPPORTED
  );
}
