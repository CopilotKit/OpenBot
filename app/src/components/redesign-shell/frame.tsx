import { Outlet, useRouterState } from "@tanstack/react-router";
import { Fragment, type ReactNode, useEffect, useState } from "react";
import {
  DuplicateBotProvider,
  openDuplicateInMaker,
} from "@/components/bot-settings/duplicate-bot";
import { NeedsYouPanel } from "@/components/chief-of-staff/needs-you-panel";
import { ImportReminderBanner } from "@/components/imports/import-reminder";
import { ItemDialog } from "@/components/items/item-page";
import { ConnectionBanner } from "@/components/layout/connection-banner";
import { LicenceBanner } from "@/components/layout/licence-banner";
import { PageArrival } from "@/components/layout/page-arrival";
import { PlanBanner } from "@/components/layout/plan-banner";
import { SelfHostBanner } from "@/components/layout/self-host-banner";
import { SupportSessionBanner } from "@/components/layout/support-session-banner";
import { UpdateBanner } from "@/components/layout/update-banner";
import { BillingBanner } from "@/components/licence/billing-bar";
import { MovedAppsBanner } from "@/components/moves/moved-apps-notice";
import { MovedBotKeysBanner } from "@/components/moves/moved-bot-keys-notice";
import { MovedElsewhereBanner } from "@/components/moves/moved-elsewhere-banner";
import { LeftOrganizationBanner } from "@/components/organizations/left-organization-banner";
import {
  PhoneRowPreview,
  PhoneSheetItem,
  PhoneSheetRule,
  PhoneShell,
  pinSwipeAction,
  SwipeRow,
} from "@/components/redesign-phone";
import { KeptStateProvider } from "@/lib/kept-state";
import { useFollowTheKeyboard } from "@/lib/visible-screen";
import { useActiveSkin } from "@/skins/registry";
import { BotRail } from "./bot-rail/bot-rail";
import { RailsToggle, useShellHotkeys } from "./rails-toggle";
import { HiddenRailOpeners } from "./settings-openers";
import { LIST_ID, RAILS_ID, ShellProvider, useShell } from "./shell-state";
import { useOpenPhoneList } from "./side-panel/phone-list";
import {
  SidePanelHost,
  SidePanelProvider,
  useSidePanel,
} from "./side-panel/side-panel";
import type { RowPreview, WrapRow } from "./subthread-list/row";
import { SubthreadList } from "./subthread-list/subthread-list";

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
          <SidePanelProvider>
            <Shell list={list} />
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
  return (
    <div
      className="redesign-shell"
      data-names-open={shell.namesOpen ? "" : undefined}
      data-rails={rails}
      data-focus-mode={shell.focusMode ? "" : undefined}
      data-small={shell.small ? "" : undefined}
      data-skin-variant={variant ? skin.id : undefined}
      data-skin-column={column}
      data-rails-hidden={railsHidden ? "" : undefined}
    >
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
      </div>
      {overlay ? (
        <button
          aria-label="Close navigation"
          className="fixed inset-0 z-39 bg-black/10 supports-backdrop-filter:backdrop-blur-xs"
          onClick={() => shell.setRailsOpen(false)}
          tabIndex={-1}
          type="button"
        />
      ) : null}
      <div className="shell-main" inert={overlay}>
        {railsHidden ? null : (
          <>
            {/* The page's head draws it in its own row where it has one (`SidebarToggle`). */}
            {shell.toggleInHead ? null : <RailsToggle />}
            <HiddenRailOpeners />
          </>
        )}
        {Top ? <Top /> : null}
        <SupportSessionBanner />
        <BillingBanner />
        <ConnectionBanner />
        <LeftOrganizationBanner />
        <PlanBanner />
        <MovedElsewhereBanner />
        <MovedAppsBanner />
        <MovedBotKeysBanner />
        <ImportReminderBanner />
        <LicenceBanner />
        <UpdateBanner />
        <SelfHostBanner />
        <div className="flex min-h-0 flex-1">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            <PageArrival>
              <Outlet />
            </PageArrival>
          </div>
          <NeedsYouPanel />
          <ItemDialog />
        </div>
        {Bottom ? <Bottom /> : null}
      </div>
      <SidePanelHost />
      {shell.small ? (
        <PhoneShell
          tabs={!variant?.ownsPhoneTabs}
          closeList={() => panel.close()}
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
  );
}
