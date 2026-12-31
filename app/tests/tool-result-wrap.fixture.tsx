import { createRoot } from "react-dom/client";
import { ServerToolLine } from "@/components/channels/chat-transcript";
import { StepOutput } from "@/components/channels/tool-activity";
import { REFUSAL_MARKER } from "@/lib/plugins/tool-result";

/**
 * A refused step's answer, for tool-result-wrap-browser.test.tsx, in both places a step opens to
 * what it got back: a step in a folded group (`StepOutput`) and a step on its own line
 * (`ServerToolLine`). The refusal names the action it refused in full, one long unbroken token, as
 * the server writes it when an admin made the connector read-only.
 */
export const REFUSAL = `An admin made the composio-googlecalendar connector read-only for every Bot in this organization, and composio-googlecalendar/GOOGLECALENDAR_SYNC_CALENDAR_STATE isn't confirmed to only read, so you may not use it.`;

function Screen() {
  return (
    <main className="mx-auto w-full max-w-3xl space-y-6 px-4 py-6">
      <section aria-label="In a group" className="pl-5">
        <StepOutput output={REFUSAL} />
      </section>
      <section aria-label="On its own line">
        <ServerToolLine
          name="mcp__composio-googlecalendar__GOOGLECALENDAR_SYNC_CALENDAR_STATE"
          result={`${REFUSAL_MARKER} ${REFUSAL}`}
        />
      </section>
    </main>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Screen />);
