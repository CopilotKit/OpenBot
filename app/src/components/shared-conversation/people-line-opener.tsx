import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import { PeopleContextLine } from "./people-context-line";
import { SharedPeoplePanel } from "./people-panel";

/** The panel's name on the side panel's own Back. */
export const PEOPLE_PANEL = "shared-people";

/**
 * "3 people · 2 Bots" at the top of a shared conversation, in the new design's frame: pressing it
 * opens People in this conversation in the side panel, beside the conversation on a wide window and
 * over it on a narrow one, with the side panel's own Back and Close. Leaving closes the panel; the
 * conversation then says the person no longer has access, as it does when someone takes them out.
 */
export function PeopleLineOpener({
  channelId,
  title,
}: {
  channelId: string;
  title?: string;
}) {
  const panel = useSidePanel();
  const open = panel.current?.name === PEOPLE_PANEL;
  return (
    <PeopleContextLine
      channelId={channelId}
      expanded={open}
      onOpen={() =>
        open
          ? panel.close()
          : panel.open(
              { name: PEOPLE_PANEL, chat: channelId, bot: null },
              "People in this conversation",
              <SharedPeoplePanel
                channelId={channelId}
                onLeft={() => panel.close({ focus: false })}
                title={title}
              />,
            )
      }
    />
  );
}
