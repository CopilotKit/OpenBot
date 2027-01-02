import { useQuery } from "@tanstack/react-query";
import type { AgentProfile } from "@/lib/agents/queries";
import { botAdminQueryOptions } from "@/lib/deployment/queries";
import { botDeterminedQueryOptions } from "./queries";

/**
 * Where a Bot's instructions live, and so how a copy's are changed:
 * - `file`: its INSTRUCTIONS.md, where Bot Admin is offered; a copy's file is replaced.
 * - `own`: instructions kept apart from What it does (the starter Bot's). The app can't change a
 *   copy's yet, so New Bot shows them read-only; the copy keeps them as the server copies them.
 * - `description`: it runs on What it does (as New Bot makes a Bot); a copy's is changed there.
 */
export type CopiedInstructionsHome = "file" | "own" | "description";

/**
 * What a Bot is told, read for New Bot's copy of it (Duplicate Bot), in Bot Admin's order:
 * INSTRUCTIONS.md, its own instructions, What it does. `known` is false until Bot Admin's answer and,
 * where it is offered, the Bot's INSTRUCTIONS.md have arrived, so the dialog never fills in, or
 * creates from, What it does in place of instructions that were still on their way.
 *
 * Found 1 Jan 2027: New Bot filled a copy's Instructions from the original's What it does, and saved
 * an edit there as the copy's description, so a Bot whose instructions differ from its description
 * was copied showing the wrong text, and an edit to it never reached what the copy is told. ChatGPT's
 * GPTs, Claude's Projects and Gemini's Gems keep a description apart from the instructions.
 */
export function useCopiedInstructions(source: AgentProfile | undefined): {
  text: string;
  home: CopiedInstructionsHome;
  known: boolean;
} {
  const botAdmin = useQuery({
    ...botAdminQueryOptions(),
    enabled: source !== undefined && botAdminQueryOptions().enabled !== false,
  });
  const offered = botAdmin.data === true;
  const file = useQuery({
    ...botDeterminedQueryOptions(source?.id ?? ""),
    enabled: source !== undefined && offered,
    retry: false,
  });
  if (!source) return { text: "", home: "description", known: true };
  // A refused read of the file (an older server, Bot Admin turned off) falls back below.
  const known =
    botAdmin.fetchStatus === "idle" && (!offered || !file.isPending);
  const kept = offered ? file.data?.instructions : undefined;
  if (kept?.supported === true) return { text: kept.text, home: "file", known };
  if (typeof source.instructions === "string")
    return { text: source.instructions, home: "own", known };
  return { text: source.roleDescription, home: "description", known };
}
