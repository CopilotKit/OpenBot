import { useRenderTool } from "@copilotkit/react-core/v2";
import { z } from "zod";
import {
  MorningBriefCard,
  type RecordedBrief,
} from "@/components/tasks-list/morning-brief-card";

/**
 * The morning brief's card in the Chief of Staff's conversation (`openbot_morning_brief`).
 *
 * RENDER ONLY, AND SAID BY OPENBOT. No Bot calls it: when the brief's look ends, the server reads the
 * Tasks list and records this one call in the conversation, naming the brief. Recorded, it is drawn
 * again on every reload and on every device; the card reads the brief by that id, as it stands now.
 *
 * ALWAYS THE CARD, NEVER A STEP. The brief is named by the call's arguments and again by its answer
 * (`{ brief, summary, counts }`), so a call whose arguments came without it is still the brief, and
 * a brief this OpenBot no longer holds (a conversation moved from another) is drawn from what was
 * said with it. Found in dogfooding (11 Dec 2026): a window with no card for it showed the brief as a
 * step opening to a JSON block.
 */
export const MORNING_BRIEF_TOOL = "openbot_morning_brief";

const parameters = z.object({ briefId: z.string().optional() });

const answer = z.object({
  brief: z.string().optional(),
  summary: z.string().optional(),
  counts: z
    .object({
      needsYou: z.number().optional(),
      beingHandled: z.number().optional(),
      done: z.number().optional(),
    })
    .partial()
    .optional(),
});

/** What the call answered, read as the brief it names, or nothing when it isn't one. */
export function recordedBrief(result: unknown): RecordedBrief | null {
  if (typeof result !== "string" || !result.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(result);
  } catch {
    return null;
  }
  const read = answer.safeParse(parsed);
  if (!read.success) return null;
  const { brief, summary, counts } = read.data;
  return {
    ...(brief ? { briefId: brief } : {}),
    summary: summary ?? "",
    counts: {
      needsYou: counts?.needsYou ?? 0,
      beingHandled: counts?.beingHandled ?? 0,
      done: counts?.done ?? 0,
    },
  };
}

export function MorningBriefTool() {
  useRenderTool({
    name: MORNING_BRIEF_TOOL,
    parameters,
    render: ({ parameters: given, result }) => {
      const recorded = recordedBrief(result);
      const briefId = given?.briefId || recorded?.briefId;
      if (briefId)
        return (
          <MorningBriefCard
            briefId={briefId}
            {...(recorded ? { recorded } : {})}
          />
        );
      return recorded ? <MorningBriefCard recorded={recorded} /> : null;
    },
  });
  return null;
}
