/**
 * How an activity report (showActivityReport) reads its figures: as the Bot that drew it, through
 * callComponentFunction. Every conversation that draws the Bot's cards hands this to them (./context.ts), a
 * conversation of one and a shared one alike.
 */
import { ORGANIZATION_ID } from "../api";
import { callComponentFunction } from "../api/generated/components/components";
import { pressSaid } from "../unsent";
import type { ReportRead } from "./context";

export async function readReportAs(
  botId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<ReportRead> {
  try {
    const result = await callComponentFunction(
      ORGANIZATION_ID,
      botId,
      "showActivityReport",
      { function: name, arguments: args },
    );
    return result.allowed
      ? { allowed: true, data: result.data }
      : { allowed: false, reason: result.reason ?? undefined };
  } catch (failure) {
    return {
      allowed: false,
      reason: pressSaid(
        failure,
        "Couldn't read that data. Try again in a moment.",
      ),
    };
  }
}
