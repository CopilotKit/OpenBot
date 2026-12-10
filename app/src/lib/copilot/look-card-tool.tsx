import { useRenderTool } from "@copilotkit/react-core/v2";
import { z } from "zod";
import { LookCard, type LookCardArgs } from "@/components/tasks-list/look-card";

/**
 * A look's card in the Chief of Staff's conversation (`openbot_look_raised`).
 *
 * RENDER ONLY, AND SAID BY OPENBOT. No Bot calls it: when any look of the Chief of Staff's raised
 * something, whatever woke it and whichever Bot holds the role, the server records this one call in
 * the conversation with what was raised (server/src/chief-of-staff/chat.ts). Recorded, it is drawn
 * again on every reload and on every device; each entry is read on the Tasks list as it stands now.
 */
export const LOOK_CARD_TOOL = "openbot_look_raised";

const entry = z.object({
  entryId: z.string(),
  title: z.string(),
  speed: z.string(),
  bots: z.array(z.object({ id: z.string(), name: z.string() }).passthrough()),
});
const parameters = z.object({
  lookId: z.string().optional(),
  wake: z.string().optional(),
  event: z.object({ app: z.string(), name: z.string() }).nullish(),
  at: z.string().optional(),
  raised: z.array(entry).optional(),
  more: z.number().optional(),
});

export function LookCardTool() {
  useRenderTool({
    name: LOOK_CARD_TOOL,
    parameters,
    render: ({ parameters: given }) =>
      given?.lookId && given.raised?.length ? (
        <LookCard
          args={
            {
              lookId: given.lookId,
              wake: given.wake ?? "",
              event: given.event ?? null,
              at: given.at ?? "",
              raised: given.raised as unknown as LookCardArgs["raised"],
              more: given.more ?? 0,
            } satisfies LookCardArgs
          }
        />
      ) : null,
  });
  return null;
}
