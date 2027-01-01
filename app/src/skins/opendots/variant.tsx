import { useQuery } from "@tanstack/react-query";
import { Link, type LinkProps } from "@tanstack/react-router";
import type { ReactElement } from "react";
import { DesktopAppMenuItem } from "@/components/app-sidebar/desktop-app-item";
import { TroubleshootingLogsMenuItem } from "@/components/app-sidebar/troubleshooting-logs-item";
import { COMPUTER_PANEL } from "@/components/computer/redesign-computer";
import { openTeamFeatures } from "@/components/edition/team-features-dialog";
import {
  IconBook,
  IconClockHour3,
  IconDeviceDesktop,
  IconDots,
  IconPlus,
  IconSearch,
} from "@/components/icons";
import { OpenBotVersion } from "@/components/layout/openbot-version";
import {
  COMMAND_MENU_KEYS,
  openCommandMenu,
} from "@/components/navigation/command-menu";
import { SkinHeadSlot } from "@/components/redesign-shell/head-slot";
import { useShell } from "@/components/redesign-shell/shell-state";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { useOffersMemory } from "@/lib/deployment/queries";
import { memoriesQueryOptions } from "@/lib/memory";
import {
  type NavigationItem,
  sidebarNavigation,
  useNavigationItems,
} from "@/lib/navigation";
import { routinesQueryOptions } from "@/lib/routines/queries";
import { cn } from "@/lib/utils";
import type { SkinVariant } from "../types";
import { PauseControl } from "./frame";
import { CoworkerPersona } from "./persona";
import { botName } from "./place";
import { dotOrder, openDotsComputer } from "./variant-computer";
import { type DotsPlace, useDotsPlace } from "./variant-place";

/**
 * OPENDOTS IN THE NEW DESIGN: the new design's frame with its rails shown. The new design's Bot rail
 * is OpenDots' dot rail and its subthread list is the Dots sidebar, at OpenDots' 220px (variant.css),
 * so order, groups, pins, New Bot and every conversation's menu work as they do everywhere else. Over
 * the page sits OpenDots' 64px top bar: the frame's own rails toggle in its corner, the breadcrumb
 * (the Bot, then the subthread), Pause or Resume for the Bot on screen, and the computer toggle,
 * which opens the Bot's computer in the new design's side panel. What the new rail doesn't carry from
 * OpenDots' rail is on the bar too: New chat, the command palette, Routines and Memories (OpenDots'
 * own screens), and a menu with OpenBot's other destinations, the version, the desktop app and the
 * troubleshooting logs. A Bot's empty chat shows OpenDots' coworker persona.
 *
 * It opens no connection of its own: the frame's one live connection serves it, and the bar reads
 * only what the frame and its pages read.
 */
export const opendotsVariant: SkinVariant = {
  rails: "shown",
  Top: DotsTop,
  // The breadcrumb heads every conversation: its own head keeps only its tools.
  names: "page",
};

/** The bar's square buttons: 32px, borderless, a grey glyph that darkens on hover. */
const barButton =
  "size-8 rounded-lg text-(--opendots-icon) hover:bg-(--opendots-hover) hover:text-foreground [&_svg]:size-[18px]";

/** The same square, for a button that goes somewhere. */
const barLink = cn(
  buttonVariants({ size: "icon", variant: "ghost" }),
  barButton,
);

function BarTip({
  label,
  children,
}: {
  label: string;
  children: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

/** A count beside a name in a tooltip or a menu row, as OpenDots' sidebar showed it. */
function counted(label: string, count: number | undefined): string {
  return count ? `${label} · ${count}` : label;
}

/**
 * OpenBot's destinations the new design's rail doesn't carry: the rail has Home, Inbox (Chief of
 * Staff's place in the new design), the Bots, New Bot, Billing, Settings and the account; OpenDots
 * draws Routines and Memories as its own screens.
 */
const ON_THE_RAIL: ReadonlySet<string> = new Set([
  "chief-of-staff",
  "routines",
  "memory",
  "settings",
]);

function DotsTop() {
  const place = useDotsPlace();
  const shell = useShell();
  return (
    <>
      {/*
       * The bar is the window's title bar in OpenBot Desktop on macOS: a press anywhere on it but a
       * button moves the window (`data-desktop-drag`, read by the desktop on macOS only).
       */}
      <header
        className="flex h-16 shrink-0 items-center gap-4 border-(--opendots-line) border-b bg-(--opendots-topbar) pr-[22px] phone:gap-2.5 phone:pr-[15px]"
        data-desktop-drag="deep"
        data-opendots-chrome=""
        data-opendots-topbar=""
      >
        {/* Room for the frame's own rails toggle, which variant.css seats here. */}
        <span
          aria-hidden
          className="h-px shrink-0"
          data-opendots-toggle-room=""
        />
        <Breadcrumb place={place} />
        <div className="flex shrink-0 items-center gap-[15px] phone:gap-1.5">
          {/*
           * The page's head tools, in the bar rather than a row under it (head-slot.tsx). The bar has
           * its own search (the command palette), so the page's is not drawn beside it; a phone's bar
           * has room for a few, so a conversation's head keeps its row of tools there.
           */}
          <SkinHeadSlot
            className="gap-[15px] phone:gap-1.5"
            few={shell.small}
            ownSearch
          />
          <BotPause botId={place.botId} />
          {shell.small ? null : <BarExtras place={place} />}
          <MoreMenu phone={shell.small} place={place} />
          <ComputerToggle botId={place.botId} chat={place.channelId} />
        </div>
      </header>
      {place.coworkerHome && place.botId ? (
        <CoworkerPersona botId={place.botId} />
      ) : null}
    </>
  );
}

function Breadcrumb({ place }: { place: DotsPlace }) {
  return (
    <nav
      aria-label="Breadcrumb"
      className="flex min-w-0 flex-1 items-center gap-[13px] text-(--opendots-crumb) text-[13px] phone:gap-[7px]"
    >
      {place.trail ? (
        <>
          <span className="shrink-0 phone:hidden">{place.trail}</span>
          <span aria-hidden className="shrink-0 phone:hidden">
            /
          </span>
        </>
      ) : null}
      <strong
        className="min-w-0 truncate font-medium text-(--opendots-crumb-ink)"
        data-testid="opendots-crumb"
      >
        {place.label}
      </strong>
      {place.detail ? (
        <>
          <span aria-hidden className="shrink-0">
            /
          </span>
          <strong
            className="min-w-0 truncate font-medium text-(--opendots-crumb-ink)"
            data-testid="opendots-crumb-detail"
          >
            {place.detail}
          </strong>
        </>
      ) : null}
    </nav>
  );
}

function BotPause({ botId }: { botId: string | undefined }) {
  const agents = useQuery(agentListQueryOptions());
  const name = botName(agents.data, botId);
  return botId && name ? <PauseControl botId={botId} name={name} /> : null;
}

/** New chat is with the Bot on screen when there is one, as OpenDots starts it with the open one. */
function newChatLink(botId: string | undefined): LinkProps {
  return botId
    ? { to: "/channel/new", search: { agent: botId } }
    : { to: "/channel/new" };
}

function useCounts() {
  const routines = useQuery(routinesQueryOptions());
  // No Memories where memory isn't offered (see `offersMemory`).
  const memory = useOffersMemory();
  const memories = useQuery({ ...memoriesQueryOptions(), enabled: memory });
  return {
    memory,
    routines: routines.data?.routines.length,
    memories: memories.data?.length,
  };
}

/** What OpenDots' rail had and the new design's rail doesn't, as the bar's icon buttons. */
function BarExtras({ place }: { place: DotsPlace }) {
  const counts = useCounts();
  return (
    <>
      <BarTip label="New chat">
        <Link
          {...newChatLink(place.botId)}
          aria-label="New chat"
          className={barLink}
        >
          <IconPlus />
        </Link>
      </BarTip>
      <BarTip label="Command palette">
        <Button
          aria-keyshortcuts={COMMAND_MENU_KEYS}
          aria-label="Command palette"
          className={barButton}
          onClick={openCommandMenu}
          size="icon"
          variant="ghost"
        >
          <IconSearch />
        </Button>
      </BarTip>
      <BarTip label={counted("Routines", counts.routines)}>
        <Link
          aria-label="Routines"
          className={barLink}
          params={{ screen: "routines" }}
          to="/s/$screen"
        >
          <IconClockHour3 />
        </Link>
      </BarTip>
      {counts.memory ? (
        <BarTip label={counted("Memories", counts.memories)}>
          <Link
            aria-label="Memories"
            className={barLink}
            params={{ screen: "memories" }}
            to="/s/$screen"
          >
            <IconBook />
          </Link>
        </BarTip>
      ) : null}
    </>
  );
}

function Destination({ item }: { item: NavigationItem }) {
  const Icon = item.icon;
  if (item.kind === "dialog")
    return (
      <DropdownMenuItem onClick={() => openTeamFeatures("account_menu")}>
        <Icon />
        {item.label}
      </DropdownMenuItem>
    );
  return (
    <DropdownMenuItem render={<Link to={item.to} />}>
      <Icon />
      {item.id === "bots" ? `All ${item.label}` : item.label}
    </DropdownMenuItem>
  );
}

/**
 * The bar's menu: OpenBot's destinations the new rail doesn't carry, then what OpenDots' account menu
 * had beyond the new rail's (the version, the desktop app, the troubleshooting logs). On a phone the
 * bar's icon buttons move in here too.
 */
function MoreMenu({ place, phone }: { place: DotsPlace; phone: boolean }) {
  const counts = useCounts();
  const destinations = sidebarNavigation(useNavigationItems()).filter(
    (item) => !ON_THE_RAIL.has(item.id),
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label="More"
            className={barButton}
            size="icon"
            title="More"
            variant="ghost"
          />
        }
      >
        <IconDots />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-52 p-1.5" side="bottom">
        {phone ? (
          <>
            <DropdownMenuGroup>
              <DropdownMenuItem render={<Link {...newChatLink(place.botId)} />}>
                <IconPlus />
                New chat
              </DropdownMenuItem>
              <DropdownMenuItem onClick={openCommandMenu}>
                <IconSearch />
                Command palette
              </DropdownMenuItem>
              <DropdownMenuItem
                render={
                  <Link params={{ screen: "routines" }} to="/s/$screen" />
                }
              >
                <IconClockHour3 />
                {counted("Routines", counts.routines)}
              </DropdownMenuItem>
              {counts.memory ? (
                <DropdownMenuItem
                  render={
                    <Link params={{ screen: "memories" }} to="/s/$screen" />
                  }
                >
                  <IconBook />
                  {counted("Memories", counts.memories)}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuGroup>
            <DropdownMenuSeparator />
          </>
        ) : null}
        <DropdownMenuGroup>
          {destinations.map((item) => (
            <Destination item={item} key={item.id} />
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuLabel className="pb-0">
            <OpenBotVersion className="text-[10px] text-muted-foreground leading-3" />
          </DropdownMenuLabel>
          <DesktopAppMenuItem className="gap-2 px-2 py-1.5" />
          <TroubleshootingLogsMenuItem className="gap-2 px-2 py-1.5" />
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Show or hide a computer in the new design's side panel: the Bot on screen's, else the first Bot's,
 * with OpenDots' "Computer for" picker to change it. Pressed only: nothing opens it by itself.
 */
function ComputerToggle({
  botId,
  chat,
}: {
  botId: string | undefined;
  chat: string | undefined;
}) {
  const panel = useSidePanel();
  const agents = useQuery(agentListQueryOptions());
  const open = panel.current?.name === COMPUTER_PANEL;
  // The same words as a conversation's own computer button, as it does the same thing.
  const label = open ? "Close computer" : "Open computer";
  return (
    <BarTip label={label}>
      <Button
        aria-controls={open ? "side-panel" : undefined}
        aria-expanded={open}
        aria-label={label}
        // Steps aside where the page's head puts its own computer button in the bar (variant.css).
        data-opendots-computer=""
        className={cn(
          barButton,
          open
            ? "bg-(--opendots-tab) text-foreground hover:bg-(--opendots-tab)"
            : "hover:bg-(--opendots-tab-hover)",
        )}
        onClick={() =>
          open
            ? panel.close()
            : openDotsComputer(
                panel,
                botId ??
                  (agents.data ? dotOrder(agents.data)[0]?.id : undefined),
                chat ?? null,
              )
        }
        size="icon"
        variant="ghost"
      >
        <IconDeviceDesktop />
      </Button>
    </BarTip>
  );
}
