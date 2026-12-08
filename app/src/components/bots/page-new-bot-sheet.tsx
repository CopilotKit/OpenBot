import type { BotTemplate } from "@openbot/shared/bot-templates";
import { type NavigateOptions, useNavigate } from "@tanstack/react-router";
import { NewBotSheet } from "@/components/agents/new-bot-sheet";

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
  autoCreateKey,
  createdDestination,
}: {
  open: boolean;
  /** Takes `?new` away from the page's address. */
  onClose: (replace?: boolean) => void;
  template?: BotTemplate;
  autoCreateKey?: string;
  /** Onboarding can open the Bot's first conversation instead of its profile. */
  createdDestination?: (agentId: string) => NavigateOptions;
}) {
  const navigate = useNavigate();
  return (
    <NewBotSheet
      autoCreateKey={autoCreateKey}
      onClose={() => onClose()}
      onCreated={(agentId) => {
        const destination = createdDestination?.(agentId) ?? {
          params: { agentId },
          search: {},
          to: "/bots/$agentId",
        };
        onClose(true);
        window.setTimeout(() => void navigate(destination), SHEET_CLOSE_MS);
      }}
      open={open}
      template={template}
    />
  );
}
