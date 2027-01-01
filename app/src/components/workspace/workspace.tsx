import type { LinkComponentProps } from "@tanstack/react-router";
import { openExploreBots } from "@/components/bot-settings/open-bot-settings";
import { ButtonRow, LinkRow, useFollow } from "@/components/bot-settings/rows";
import {
  ChatIcon,
  IconAiMagic,
  IconCanvas,
  IconCreditCard,
  IconInbox,
  IconPlug,
  IconWorkspace,
  ListIcon,
} from "@/components/icons";
import { useBillingAddress } from "@/components/redesign-shell/settings-openers";
import {
  type SidePanel,
  useSidePanel,
  useSidePanelIfAny,
} from "@/components/redesign-shell/side-panel/side-panel";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useInboxCount } from "@/lib/inbox/queries";
import { useRedesignDrawn } from "@/lib/redesign-drawn";

/*
 * WORKSPACE, the new design's way from Home to every place that isn't one Bot's (prototype
 * `#workspaceButton` and `inbox.library`): the nine-dot button at Home's top right opens a side panel
 * of rows, in three groups, Inbox and Routines; Explore Bots, Artifacts, Skills and Connectors; Billing
 * and Global settings. Each row opens what already exists: Explore Bots its panel, the rest their
 * pages. Inbox says how many wait for review, as the rail's Inbox counts them.
 *
 * Every row is a place everybody who reaches Home can open (lib/navigation.ts offers each of them
 * to everyone; Billing is the rail's own plan entry's address, `useBillingAddress`). The design's
 * Projects and Preview controls are left out: Projects is not in OpenBot, and Preview controls are the
 * prototype's own.
 */

/** The panel's name, for the side panel's Back and for whoever asks which panel is shown. */
export const WORKSPACE_PANEL = "workspace";

/** Open Workspace in the side panel: its button, and an address that names it. */
export function openWorkspace(panel: SidePanel) {
  panel.open(
    { name: WORKSPACE_PANEL, view: null, chat: null, bot: null },
    "Workspace",
    <Workspace />,
  );
}

function Workspace() {
  const panel = useSidePanel();
  const follow = useFollow();
  const forReview = useInboxCount();
  const billing = useBillingAddress();
  return (
    <nav
      aria-label="Workspace"
      className="bot-settings workspace"
      data-page="workspace"
    >
      <div className="workspace-group">
        <LinkRow
          chevron={!forReview}
          icon={IconInbox}
          link={{ to: "/inbox" }}
          onFollow={follow}
          title="Inbox"
          value={forReview ? `${forReview} for review` : undefined}
        />
        <LinkRow
          icon={ChatIcon.routines}
          link={{ to: "/routines" }}
          onFollow={follow}
          title="Routines"
        />
      </div>
      <div className="workspace-group">
        {/* Explore Bots opens in its place, with Back to Workspace. */}
        <ButtonRow
          icon={ListIcon.everyBot}
          onClick={() => openExploreBots(panel)}
          title="Explore Bots"
        />
        <LinkRow
          icon={IconCanvas}
          link={{ to: "/artifacts" }}
          onFollow={follow}
          title="Artifacts"
        />
        <LinkRow
          icon={IconAiMagic}
          link={{ to: "/skills" }}
          onFollow={follow}
          title="Skills"
        />
        <LinkRow
          icon={IconPlug}
          link={{ to: "/connections" }}
          onFollow={follow}
          title="Connectors"
        />
      </div>
      <div className="workspace-group">
        <LinkRow
          icon={IconCreditCard}
          // The rail's own Billing address: a section of Settings, or the billing page.
          link={{ to: billing as LinkComponentProps["to"] }}
          onFollow={follow}
          title="Billing"
        />
        <LinkRow
          icon={ChatIcon.globalSettings}
          link={{ to: "/settings" }}
          onFollow={follow}
          title="Global settings"
        />
      </div>
    </nav>
  );
}

/**
 * The nine-dot button in Home's head, just before its Search (prototype `#workspaceButton`). Only in
 * the new design, and only while no panel is open, as the design hides it then: the panel's head has
 * its own Search, and Workspace is already open or a step back.
 */
export function WorkspaceButton() {
  const drawn = useRedesignDrawn();
  const panel = useSidePanelIfAny();
  if (!drawn || !panel || panel.current) return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            aria-label="Workspace"
            className="shell-workspace"
            onClick={() => openWorkspace(panel)}
            size="icon"
            variant="ghost"
          >
            <IconWorkspace aria-hidden />
          </Button>
        }
      />
      <TooltipContent side="bottom">Workspace</TooltipContent>
    </Tooltip>
  );
}
