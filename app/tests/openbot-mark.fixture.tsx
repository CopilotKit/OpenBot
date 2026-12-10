import { createRoot } from "react-dom/client";
import AgentOrb from "@/components/agents/orb/agent-orb";
import { ForATeam } from "@/components/edition/for-a-team";
import { OpenBotLogo } from "@/components/edition/openbot-logo";

/**
 * OpenBot's mark, as openbot-mark.test.tsx loads it in a browser: the still mark large enough to
 * read its colors off, OpenBot's moving orb as the sidebar's strip and Teach a Bot's empty tab draw
 * it (`AgentOrb`, no colors of its own), and the For a team notice, whose button carries the mark
 * where a button's icon goes.
 */
const root = document.getElementById("root");
if (!root) throw new Error("no #root");
createRoot(root).render(
  <main className="flex flex-col items-start gap-8 p-8">
    <div data-testid="mark">
      <OpenBotLogo className="size-24" />
    </div>
    <div data-testid="moving">
      <AgentOrb size="96px" />
    </div>
    <ForATeam />
  </main>,
);
