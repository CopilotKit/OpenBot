import { useQuery } from "@tanstack/react-query";
import type { AgentProfile } from "@/lib/agents/queries";
import { botDeterminedQueryOptions } from "./queries";

/**
 * What a Bot is told, as Bot Admin's Instructions card and Bot settings' Setup both show it: its
 * INSTRUCTIONS.md where it keeps one, else its own instructions, else What it does. `fromFile` says
 * whether it came from INSTRUCTIONS.md, so a screen opens the file rather than the field. `text` is
 * "" while nothing is known or when the Bot is told nothing.
 */
export function useBotInstructionsText(agent: AgentProfile): {
  text: string;
  fromFile: boolean;
  /** Whether the Bot keeps instructions of its own (false: What it does stands in). */
  own: boolean;
} {
  const file = useQuery(botDeterminedQueryOptions(agent.id)).data?.instructions;
  const own = typeof agent.instructions === "string";
  const fromFile = file?.supported === true;
  const text =
    (fromFile
      ? file.text
      : own
        ? agent.instructions
        : agent.roleDescription
    )?.trim() ?? "";
  return { text, fromFile, own };
}
