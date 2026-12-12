/** Section `<delegating>`: handing real work into task threads, for a run that holds `delegate`. */

import { DELEGATE_TOOL, DELEGATING_GUIDANCE } from "../orchestration";
import { promptSection } from "./format";

/**
 * How a Bot hands real work into task threads of its own, for a run that is offered `delegate`, in
 * its own section ("delegating") after the working rules.
 *
 * EVERY BOT THAT HOLDS THE TOOL, WHATEVER RUNS IT. A Bot OpenBot runs and one on a harness are
 * offered the same `delegate`, and a harness Bot (the LangGraph Personal Assistant, the Desktop's
 * default) that was told about it only by the tool's description did the work itself every time,
 * until the person said to hand it off. Keyed on the run's tools rather than said always, because a
 * harness Bot's standing message is one text for all of its runs and a routine, a check-in and a
 * task's own thread are offered no such tool.
 */
export function delegatingGuidance(
  tools: readonly { name: string }[],
): string[] {
  return promptSection(
    "delegating",
    tools.some((tool) => tool.name === DELEGATE_TOOL)
      ? DELEGATING_GUIDANCE
      : null,
  );
}
