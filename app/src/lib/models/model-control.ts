import { useBotModelTaking } from "@/lib/bot-agents/queries";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { modelControlFor } from "./connections";
import type { PickerFor } from "./queries";
import { usePickerCatalogue } from "./run-model";

/**
 * A MESSAGE BOX'S MODEL CONTROL, the one way every box decides it: Home, a new conversation, a
 * subthread's draft and a conversation (a main chat or a subthread). The rule is `modelControlFor`;
 * this reads what it needs: how the Bot takes its model, the design as drawn, and the list the box's
 * picker reads (`picker`), read only where a control can be drawn.
 *
 * FOUND IN THE END-TO-END RUN (1 Jan 2027): a conversation with the General Assistant had no model
 * control while Home showed one for it. In the new design the server reads a built-in Bot nobody set
 * as handing work out, and the conversation's box hid its control for such a Bot, while Home's asked
 * only whether the Bot runs on OpenBot's model. Each box had its own copy of the rule. Then every
 * main chat said Auto, held on, for a Bot that hands work out, because the server dropped the pick on
 * the orchestrator's own turn; it uses it now, so such a Bot's box offers the picker.
 *
 * `bot`: the Bot the box's message goes to; null where it is picked when the message is sent; undefined
 * while it is still on its way.
 */
export function useBoxModelControl(
  bot: { id: string; runsOnOpenBotModel: boolean } | null | undefined,
  picker: PickerFor,
) {
  const taking = useBotModelTaking(bot);
  const redesignDrawn = useRedesignDrawn();
  const models = usePickerCatalogue(picker, taking === "pick");
  const control = modelControlFor(models.data, redesignDrawn, taking);
  return {
    taking,
    models,
    /** The control drawn: the picker, Auto alone, or none. */
    control,
    /** The list to hand the box's picker: none where no control is drawn. */
    catalogue: control ? models.data : undefined,
    /** The list a pick is made from and saved against: only where the person's pick is used. */
    pickFrom: taking === "pick" ? models.data : undefined,
    /** Auto alone, held on: the picker offers nothing else. */
    autoOnly: control === "auto",
  };
}
