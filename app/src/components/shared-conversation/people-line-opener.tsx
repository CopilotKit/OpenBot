import { PEOPLE_IN_GROUP } from "@openbot/shared/people-actions";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import { PeopleContextLine } from "./people-context-line";
import { SharedPeoplePanel } from "./people-panel";

/** The panel's name on the side panel's own Back. */
export const PEOPLE_PANEL = "shared-people";

/**
 * Opens People in this group in the side panel: the one way in, from the people line and from the
 * conversation's options, whose row has the panel's title (PEOPLE_IN_GROUP). Leaving closes it.
 */
export function openPeoplePanel(
  panel: ReturnType<typeof useSidePanel>,
  channelId: string,
  shared: boolean,
): void {
  panel.open(
    { name: PEOPLE_PANEL, chat: channelId, bot: null },
    PEOPLE_IN_GROUP,
    <SharedPeoplePanel
      channelId={channelId}
      onLeft={() => panel.close({ focus: false })}
      shared={shared}
    />,
  );
}

/**
 * "3 people · 2 Bots" at the top of a shared conversation or a group, in the new design's frame:
 * pressing it opens People in this group in the side panel, beside the conversation on a wide
 * window and over it on a narrow one, with the side panel's own Back and Close. Leaving closes the
 * panel; the conversation then says the person no longer has access, as it does when someone takes
 * them out.
 */
export function PeopleLineOpener({
  channelId,
  shared = true,
}: {
  channelId: string;
  /** A shared conversation; false for a plain group. */
  shared?: boolean;
}) {
  const panel = useSidePanel();
  const open = panel.current?.name === PEOPLE_PANEL;
  return (
    <PeopleContextLine
      channelId={channelId}
      expanded={open}
      onOpen={() =>
        open ? panel.close() : openPeoplePanel(panel, channelId, shared)
      }
    />
  );
}
