import { Outlet, useRouterState } from "@tanstack/react-router";
import { Fragment, type ReactNode, useEffect, useState } from "react";
import { BotsAddressesOpenHere } from "@/components/bot-settings/bots-address";
import {
  DuplicateBotProvider,
  openDuplicateInMaker,
} from "@/components/bot-settings/duplicate-bot";
import { BotMakerHost } from "@/components/bots/bot-maker-host";
import { NeedsYouPanel } from "@/components/chief-of-staff/needs-you-panel";
import { ItemDialog } from "@/components/items/item-page";
import { PageArrival } from "@/components/layout/page-arrival";
import { TopBanners } from "@/components/layout/top-banners";
import { SearchMenuBridge } from "@/components/navigation/search-menu-bridge";
import {
  PhoneRowPreview,
  PhoneSheetItem,
  PhoneSheetRule,
  PhoneShell,
  pinSwipeAction,
  SwipeRow,
} from "@/components/redesign-phone";
import { useInputModality } from "@/lib/input-modality";
import { KeptStateProvider } from "@/lib/kept-state";
import { useFollowTheKeyboard } from "@/lib/visible-screen";
import { useActiveSkin } from "@/skins/registry";
import { BotRail } from "./bot-rail/bot-rail";
import { HeadSlotProvider } from "./head-slot";
import { useListWidth } from "./list-width";
import { RailsToggle, useShellHotkeys } from "./rails-toggle";
import { HiddenRailOpeners } from "./settings-openers";
import { LIST_ID, RAILS_ID, ShellProvider, useShell } from "./shell-state";
import { PANEL_ADDRESSES } from "./side-panel/panel-addresses";
import {
  sharePhoneListOpener,
  useOpenPhoneList,
} from "./side-panel/phone-list";
import {
  SidePanelHost,
  SidePanelProvider,
  useSidePanel,
} from "./side-panel/side-panel";
import { SkipLinks } from "./skip-links";
import type { RowPreview, WrapRow } from "./subthread-list/row";
import { SubthreadList } from "./subthread-list/subthread-list";
import { UndoProvider } from "./subthread-list/undo-toast";

/**
 * THE NEW DESIGN'S FRAME, drawn only where the server offers the new design (`useRedesign`): the Bot
 * rail, the list of the chosen Bot's subthreads, the page, and the side panel. Everywhere else the
 * app keeps today's frame, untouched.
 */
export function RedesignFrame({
  list,
}: {
  /** What the second column holds in place of the subthread list: Settings' navigation. */
  list?: ReactNode;
} = {}) {
  // A heading focused as it lands shows its mark only for the keyboard.
  useInputModality();
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.redesign = "";
    return () => {
      delete root.dataset.redesign;
    };
  }, []);
  /*
   * The phone's keyboard, followed as every other frame one screen tall follows it
   * (lib/visible-screen.ts): the phone shell, its sheets and the dock read `data-keyboard-open` and
   * `--visible-height`, which only this sets.
   */
  useFollowTheKeyboard();
  // Duplicate Bot, in Bot settings' Setup, opens New Bot as the copy.
  return (
    <KeptStateProvider>
      <DuplicateBotProvider open={openDuplicateInMaker}>
        <ShellProvider>
          {/* The panel shown lives in the address (panel-addresses.tsx). */}
          <SidePanelProvider addresses={PANEL_ADDRESSES}>
            {/* One Undo for the list and a conversation's own options. */}
            <UndoProvider>
              <Shell list={list} />
            </UndoProvider>
            <SearchMenuBridge />
            {/*
             * New Bot, opened from anywhere (`openBotMaker`): in every frame of the new design, Settings'
             * and Bot admin's too, so the rail's + and Explore Bots' New Bot open it wherever they are.
             */}
            <BotMakerHost />
            {/* A link to today's Bots pages opens Explore Bots or New Bot here (bots-address.tsx). */}
            <BotsAddressesOpenHere />
          </SidePanelProvider>
        </ShellProvider>
      </DuplicateBotProvider>
    </KeptStateProvider>
  );
}

/**
 * A phone's subthread row: swipe left to pin or unpin it (redesign-phone's SwipeRow); hold it, or
 * press the menu key or Shift+F10, for its options under a preview of it (PhoneRowPreview).
 */
export const swipeToPin: WrapRow = (row, facts) => (
  <PhoneRow facts={facts} key={facts.id}>
    {row}
  </PhoneRow>
);

function PhoneRow({
  facts: { id, title, pinned, togglePin, preview },
  children,
}: {
  facts: Parameters<WrapRow>[1];
  children: ReactNode;
}) {
  const [held, setHeld] = useState<{
    anchor: HTMLElement;
    preview: RowPreview;
  } | null>(null);
  const [open, setOpen] = useState(false);
  return (
    <>
      <SwipeRow
        enabled
        end={pinSwipeAction({ title, pinned, onToggle: togglePin })}
        kind="pin"
        onPreview={(anchor) => {
          setHeld({ anchor, preview: preview() });
          setOpen(true);
        }}
        rowKey={id}
      >
        {children}
      </SwipeRow>
      {held ? (
        <PhoneRowPreview
          anchor={held.anchor}
          bot={held.preview.bot}
          byYou={held.preview.byYou}
          onOpen={held.preview.open}
          onOpenChange={setOpen}
          open={open}
          status={held.preview.status}
          text={held.preview.text}
          title={held.preview.title}
        >
          {/* Open subthread is the preview itself, at the top. */}
          {held.preview.options
            .filter((option) => option.key !== "open")
            .map((option) => (
              <Fragment key={option.key}>
                {option.ruleBefore ? <PhoneSheetRule /> : null}
                <PhoneSheetItem
                  data-action={option.key}
                  icon={option.icon}
                  onClick={() => {
                    setOpen(false);
                    option.run();
                  }}
                  tone={option.danger ? "danger" : undefined}
                >
                  {option.label}
                </PhoneSheetItem>
              </Fragment>
            ))}
        </PhoneRowPreview>
      ) : null}
    </>
  );
}

function Shell({ list }: { list?: ReactNode }) {
  const shell = useShell();
  const panel = useSidePanel();
  const openPhoneList = useOpenPhoneList();
  useShellHotkeys();
  // The person's skin, as a variant of this frame (skins/types.ts `SkinVariant`), or none.
  const skin = useActiveSkin();
  const variant = skin.variant;
  const location = useRouterState({ select: (state) => state.location });
  // Inbox is across every Bot, so its pages have no Bot's subthread list beside them: the rail, then
  // Inbox, as the design draws it.
  const atInbox =
    location.pathname === "/inbox" || location.pathname.startsWith("/inbox/");
  /*
   * A skin that reaches the Bots and subthreads through its own chrome never draws the Bot rail or
   * the subthread list. Settings' navigation, which a page passes as `list`, still shows: it is how
   * the person moves around Settings.
   */
  const botsHidden = variant?.rails === "hidden";
  const railsHidden = botsHidden && list === undefined;
  const overlay = !railsHidden && shell.small && shell.railsOpen;
  // A desktop keeps the Bot rail when the list is hidden; focus mode, and a small screen's closed
  // rails, hide both.
  const rails =
    railsHidden || shell.focusMode || (shell.small && !shell.railsOpen)
      ? "closed"
      : shell.railsOpen
        ? "open"
        : "list-closed";
  const column = variant
    ? (variant.column?.(
        location.pathname,
        location.search as Record<string, unknown>,
      ) ?? "page")
    : undefined;
  const { Top, Bottom } = variant ?? {};
  /*
   * The list's width, dragged on its edge and remembered (list-width.tsx). A skin draws its own
   * sidebar at its own width, and a small screen's rails open over the page at theirs.
   */
  const listWidth = useListWidth();
  const resizable = !variant && !shell.small && rails === "open" && !atInbox;
  return (
    // One head slot for the page's head and the skin's bar (head-slot.tsx).
    <HeadSlotProvider names={Top ? variant?.names : undefined}>
      <div
        className="redesign-shell"
        data-names-open={shell.namesOpen ? "" : undefined}
        data-rails={rails}
        data-focus-mode={shell.focusMode ? "" : undefined}
        data-small={shell.small ? "" : undefined}
        data-skin-variant={variant ? skin.id : undefined}
        data-skin-column={column}
        data-skin-top={Top ? "" : undefined}
        data-skin-names={variant?.names}
        data-rails-hidden={railsHidden ? "" : undefined}
        style={resizable ? listWidth.style : undefined}
      >
        <SkipLinks settings={list !== undefined} />
        <div
          className="shell-rails"
          data-overlay={overlay ? "" : undefined}
          id={RAILS_ID}
        >
          {botsHidden ? null : <BotRail />}
          <div
            className="shell-list"
            hidden={rails === "list-closed" || atInbox}
            id={LIST_ID}
          >
            {list ?? <SubthreadList />}
          </div>
          {listWidth.grip(resizable)}
        </div>
        {overlay ? (
          <button
            aria-label="Close navigation"
            className="fixed inset-0 z-39 bg-backdrop supports-backdrop-filter:backdrop-blur-xs"
            onClick={() => shell.setRailsOpen(false)}
            tabIndex={-1}
            type="button"
          />
        ) : null}
        <div className="shell-main" inert={overlay}>
          {/* A skin's own chrome over the page (skins/types.ts `SkinVariant.Top`), above the banners. */}
          {Top ? <Top /> : null}
          {/* Every top banner, in one strip above the lane (components/layout/top-banners.tsx). */}
          <TopBanners>
            {/* The content lane: the rails toggle and the page, under the strip, so no banner is under the toggle. */}
            <div className="shell-lane">
              {railsHidden ? null : (
                <>
                  {/* The page's head draws it in its own row where it has one (`SidebarToggle`). */}
                  {shell.toggleInHead ? null : <RailsToggle />}
                  <HiddenRailOpeners />
                </>
              )}
              <div className="flex min-h-0 flex-1">
                {/*
                 * The page's one main landmark: the content column only. The rails, the Needs you panel and
                 * the side panel beside it are not the page's main content, and no page draws its own.
                 */}
                <main className="flex min-h-0 min-w-0 flex-1 flex-col">
                  <PageArrival>
                    <Outlet />
                  </PageArrival>
                </main>
                <NeedsYouPanel />
                <ItemDialog />
              </div>
            </div>
          </TopBanners>
          {Bottom ? <Bottom /> : null}
        </div>
        <SidePanelHost />
        {shell.small ? (
          <PhoneShell
            tabs={!variant?.ownsPhoneTabs}
            closeList={() => panel.close()}
            shareListOpener={sharePhoneListOpener}
            listShown={
              panel.current?.name === "chats" || panel.current?.name === "bots"
                ? panel.current.name
                : null
            }
            openList={(kind, options) =>
              openPhoneList(kind, { ...options, wrapRow: swipeToPin })
            }
          />
        ) : null}
      </div>
    </HeadSlotProvider>
  );
}
