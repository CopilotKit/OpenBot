import { useEffect, useRef } from "react";
import { IconBell } from "@/components/icons";
import { usePlanPanel } from "@/components/planning/openers";
import { useSidePanelIfAny } from "@/components/redesign-shell/side-panel/side-panel";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import type { AgentProfile } from "@/lib/agents/queries";
import { ProactivityTab } from "./proactivity-tab";

/*
 * A BOT'S PROACTIVITY WHERE A PAGE HOLDS IT: the Bot's Proactivity page, and Bot admin's Routines &
 * triggers tab. Today those pages draw its controls. In the new design the one screen for them is the
 * side panel's Proactivity (the design's `proactivity` panel, opened from Bot settings), so each of
 * those pages says so and opens it there, rather than drawing the same switches a second time
 * (app/tests/proactivity-settings-one-screen.test.ts).
 */
export function BotProactivity({
  agent,
  openNow = false,
}: {
  agent: AgentProfile;
  /** Opens the panel on arrival: the Bot's own Proactivity address, which only ever opened this. */
  openNow?: boolean;
}) {
  // The side panel is there exactly where the new design's frame is drawn.
  const panel = useSidePanelIfAny();
  if (!panel) return <ProactivityTab agent={agent} />;
  return <OpensInPanel agent={agent} openNow={openNow} />;
}

function OpensInPanel({
  agent,
  openNow,
}: {
  agent: AgentProfile;
  openNow: boolean;
}) {
  const plan = usePlanPanel();
  const bot = { id: agent.id, name: agent.name };
  const opened = useRef(false);
  useEffect(() => {
    if (!openNow || opened.current) return;
    opened.current = true;
    plan.openProactivity({ id: agent.id, name: agent.name });
  }, [openNow, plan, agent.id, agent.name]);
  return (
    <Item data-opens-setting="proactive" size="sm" variant="outline">
      <ItemMedia variant="icon">
        <IconBell />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>Proactivity</ItemTitle>
        <ItemDescription>
          What this Bot watches, and when it tells you, in Bot settings.
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <Button
          onClick={() => plan.openProactivity(bot)}
          size="sm"
          variant="outline"
        >
          Open
        </Button>
      </ItemActions>
    </Item>
  );
}
