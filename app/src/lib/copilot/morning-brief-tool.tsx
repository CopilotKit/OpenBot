import { useRenderTool } from "@copilotkit/react-core/v2";
import { z } from "zod";
import { MorningBriefCard } from "@/components/tasks-list/morning-brief-card";

/**
 * The morning brief's card in the Chief of Staff's conversation (`openbot_morning_brief`).
 *
 * RENDER ONLY, AND SAID BY OPENBOT. No Bot calls it: when the brief's look ends, the server reads the
 * Tasks list and records this one call in the conversation, naming the brief
 * (server/src/proactive/morning-brief.ts). Recorded, it is drawn again on every reload and on every
 * device; the card reads the brief by that id, as it stands now.
 */
export const MORNING_BRIEF_TOOL = "openbot_morning_brief";

const parameters = z.object({ briefId: z.string().optional() });

export function MorningBriefTool() {
  useRenderTool({
    name: MORNING_BRIEF_TOOL,
    parameters,
    render: ({ parameters: given }) =>
      given?.briefId ? <MorningBriefCard briefId={given.briefId} /> : null,
  });
  return null;
}
