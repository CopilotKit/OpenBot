import type { BotTemplate } from "@openbot/shared/bot-templates";
import { useNavigate } from "@tanstack/react-router";
import { NewBotSheet } from "@/components/agents/new-bot-sheet";
import { useRedesign } from "@/lib/deployment/queries";

/** Just longer than the sheet's 200ms exit, so it has finished sliding away before the page changes. */
const SHEET_CLOSE_MS = 240;

/**
 * New Bot over one of the Bots pages (the roster, the Templates tab, a template's details), opened
 * by the page's `?new` and closed by taking it away, so Back closes the sheet and the page beneath
 * stays mounted. With a template, the sheet opens filled in from it.
 *
 * When the Bot is made the sheet closes first, then the app goes to the Bot. Navigating straight to
 * the Bot unmounted the page with the sheet still on it, so it vanished instead of sliding away.
 * Replacing the `?new` entry means Back from the new Bot lands on the page it was made from, not on
 * an empty sheet.
 */
export function PageNewBotSheet({
  open,
  onClose,
  template,
  agentAddress,
}: {
  open: boolean;
  /** Takes `?new` away from the page's address. */
  onClose: (replace?: boolean) => void;
  template?: BotTemplate;
  /** The address of an agent to connect, from the page's link, filled in on the address step. */
  agentAddress?: string;
}) {
  const navigate = useNavigate();
  /*
   * The new design's dialog carries its orb to the new Bot's first view in the same moment the page
   * changes, so nothing waits for the dialog to leave.
   */
  const redesign = useRedesign();
  return (
    <NewBotSheet
      agentAddress={agentAddress}
      onClose={() => onClose()}
      onCreated={(agentId) => {
        onClose(true);
        window.setTimeout(
          () =>
            void navigate({
              params: { agentId },
              search: {},
              to: "/bots/$agentId",
            }),
          redesign ? 0 : SHEET_CLOSE_MS,
        );
      }}
      open={open}
      template={template}
    />
  );
}
