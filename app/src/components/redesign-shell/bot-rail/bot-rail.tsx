import { Link, useRouterState } from "@tanstack/react-router";
import { useEffect, useId, useRef } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  IconChevronDown,
  IconChevronRight,
  IconDots,
  IconHome,
  IconInbox,
  IconMessageQuestion,
  IconPlus,
  ListIcon,
} from "@/components/icons";
import { openBotMaker } from "@/lib/bot-maker";
import { finishAttributes } from "@/lib/finish";
import { useInboxCount } from "@/lib/inbox/queries";
import { useOpenMainChat } from "@/lib/main-chat/mutations";
import { railSignalLabel, topUnits } from "@/lib/sidebar-layout/rail-order";
import type { BotGroup } from "@/lib/sidebar-layout/types";
import { BotChatLink } from "../bot-link";
import { useHomeChosen, useShell } from "../shell-state";
import { useOpenBot, useRailArrange } from "./rail-arrange";
import { RailFooter } from "./rail-footer";
import { RailHint, RailHints } from "./rail-hint";
import { type RailModel, useRailModel } from "./rail-model";
import { type OrbWindow, RailOrb, useOrbWindow } from "./rail-orb";

/**
 * THE BOT RAIL, the new design's first column: Home and Inbox, then the person's Bots as orbs (with
 * their names when shown), in the person's own order and groups where OpenBot offers them, New Bot
 * under them, and usage, Settings and the account pinned at the foot.
 *
 * Choosing a Bot opens its main chat. A Bot's orb says when it needs the person, or has something
 * unread. Where the order is the person's own, a Bot moves by dragging it, with Alt+Up and Alt+Down,
 * or from its menu (right-click, the Menu key, Shift+F10), and dropping one Bot on another's orb makes
 * a group of the two. Every move is said to a screen reader.
 */
export function BotRail() {
  const shell = useShell();
  const model = useRailModel();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const openMainChat = useOpenMainChat();
  const listRef = useRef<HTMLDivElement>(null);
  const ungroupRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const { order, arrangeable } = model;
  const watchOrb = useOrbWindow(model.profiles.size);
  // Inbox's badge is the number its For review tab shows, so the two always agree: nothing until the
  // list has been read, never a count of the app's own in its place.
  const forReview = useInboxCount();
  const namesOpen = shell.namesOpen;
  const arrange = useRailArrange({
    model,
    list: listRef,
    namesOpen,
    phone: false,
    ungroup: ungroupRef,
  });

  /*
   * Home is current on Home and on what the person opened from its list (`useHomeChosen`): the
   * design's rail marks the list in use. Inbox is current on its list and on a finding's page.
   */
  const homeChosen = useHomeChosen();
  const destination = homeChosen
    ? "home"
    : pathname === "/inbox" || pathname.startsWith("/inbox/")
      ? "inbox"
      : null;
  const selectedBot = useOpenBot();

  const unfoldAndShow = (group: BotGroup) => {
    if (group.folded) arrange.setFolded(group, false);
    arrange.focusAfter.current = { kind: "group", id: group.id };
    shell.setNamesOpen(true);
  };

  useWholeRows(listRef);
  useEdgeFades(listRef);
  useKeepSelectedInView(listRef, selectedBot, namesOpen);

  const units = topUnits(order);
  const sortableGroups = arrangeable && units.length > 1;
  const hintsOn =
    !namesOpen && !shell.small && !arrange.carrying && !arrange.quiet;
  const inboxTitle = forReview ? `Inbox · ${forReview} for review` : "Inbox";

  return (
    <nav
      aria-label="Bots"
      className="bot-rail"
      data-names={namesOpen ? "" : undefined}
      data-rail-menu-frame=""
    >
      <RailHints on={hintsOn}>
        <RailHint label="Home">
          <Link
            aria-current={destination === "home" ? "page" : undefined}
            aria-label="Home"
            className="rail-destination"
            id="hub"
            to="/"
          >
            <span aria-hidden="true" className="rail-icon">
              <IconHome />
            </span>
            <span className="rail-label">Home</span>
          </Link>
        </RailHint>
        <RailHint label={inboxTitle}>
          <Link
            aria-current={destination === "inbox" ? "page" : undefined}
            // The count is drawn for the eye and said in the name, as the design names it.
            aria-label={forReview ? `Inbox ${forReview} for review` : "Inbox"}
            className="rail-destination"
            data-count={forReview || undefined}
            id="railInbox"
            to="/inbox"
          >
            <span aria-hidden="true" className="rail-icon">
              <IconInbox />
            </span>
            <span className="rail-label">Inbox</span>
            {forReview ? <b aria-hidden="true">{forReview}</b> : null}
          </Link>
        </RailHint>
        {/* biome-ignore lint/a11y/noStaticElementInteractions: keys and the context menu reach the rows inside */}
        <div
          className="rail-list"
          id={listId}
          onContextMenu={arrange.onContextMenu}
          onKeyDown={arrange.onKeyDown}
          ref={listRef}
        >
          {order.entries.map((entry, index) => {
            const afterGroup =
              index > 0 && order.entries[index - 1]?.group !== undefined;
            if (entry.bot)
              return (
                <BotRow
                  afterGroup={afterGroup}
                  arrangeable={arrangeable}
                  botId={entry.bot.botId}
                  key={entry.bot.botId}
                  model={model}
                  onOpen={(id) => void openMainChat.open(id)}
                  selected={selectedBot === entry.bot.botId}
                  watchOrb={watchOrb}
                />
              );
            const group = entry.group;
            if (!group) return null;
            return [
              <GroupHeading
                group={group}
                key={`group-${group.id}`}
                listId={listId}
                onCaption={() => unfoldAndShow(group)}
                onFold={() => arrange.setFolded(group, !group.folded)}
                onOptions={(button) =>
                  arrange.openMenu("group", group.id, button)
                }
                sortable={sortableGroups}
              />,
              ...group.bots.map((bot) => (
                <BotRow
                  arrangeable={arrangeable}
                  botId={bot.botId}
                  folded={group.folded}
                  key={bot.botId}
                  model={model}
                  onOpen={(id) => void openMainChat.open(id)}
                  section={group.id}
                  selected={selectedBot === bot.botId}
                  watchOrb={watchOrb}
                />
              )),
            ];
          })}
        </div>
        <div className="rail-actions" data-rail-actions="">
          <div className="rail-actions-bar">
            <RailHint
              always
              label={namesOpen ? "Collapse bot rail" : "Show bot names"}
            >
              <button
                aria-controls={listId}
                aria-expanded={namesOpen}
                aria-label={namesOpen ? "Collapse bot rail" : "Show bot names"}
                className="rail-names"
                id="botNamesButton"
                onClick={() => shell.setNamesOpen(!namesOpen)}
                type="button"
              >
                <span aria-hidden="true" className="rail-disc">
                  <IconChevronRight />
                </span>
              </button>
            </RailHint>
            <div aria-hidden="true" className="rail-ungroup" ref={ungroupRef}>
              <ListIcon.leaveGroup />
              <span>Ungroup</span>
            </div>
          </div>
          <RailHint label="New Bot">
            {/* New Bot opens over the view the person is on; only a Bot made goes anywhere. */}
            <button
              aria-label="New Bot"
              className="rail-add"
              data-new-bot=""
              id="addBot"
              onClick={(event) => openBotMaker({ opener: event.currentTarget })}
              type="button"
            >
              <span aria-hidden="true" className="rail-disc">
                <IconPlus />
              </span>
              <span className="rail-label">New bot</span>
            </button>
          </RailHint>
        </div>
        <RailFooter />
      </RailHints>
      {arrange.overlays}
    </nav>
  );
}

function BotRow({
  botId,
  model,
  selected,
  arrangeable,
  section,
  folded,
  afterGroup,
  onOpen,
  watchOrb,
}: {
  botId: string;
  model: RailModel;
  selected: boolean;
  arrangeable: boolean;
  section?: string;
  folded?: boolean;
  afterGroup?: boolean;
  onOpen: (botId: string) => void;
  watchOrb: OrbWindow;
}) {
  const profile = model.profiles.get(botId);
  const signal = model.signals.get(botId) ?? "idle";
  const name = profile?.name ?? "";
  const description = railSignalLabel(signal) || undefined;
  return (
    <RailHint label={name}>
      <BotChatLink
        aria-current={selected ? "page" : undefined}
        aria-description={description}
        aria-keyshortcuts={
          arrangeable ? "Alt+ArrowUp Alt+ArrowDown" : undefined
        }
        aria-label={name}
        className="rail-bot"
        data-after-group={afterGroup ? "" : undefined}
        data-bot-row={botId}
        data-folded={folded ? "" : undefined}
        data-section={section ?? "other"}
        data-unread={signal === "unread" ? "" : undefined}
        botId={botId}
        id={`rail-bot-${botId}`}
        onOpen={() => onOpen(botId)}
        {...(profile
          ? finishAttributes(profile.avatarSeed, profile.finish)
          : {})}
      >
        <RailOrb className="rail-orb" watch={watchOrb}>
          <BotOrb
            finish={profile?.finish}
            name={name}
            seed={profile?.avatarSeed ?? null}
            size={28}
          />
          {signal === "input" ? (
            <span className="rail-notice">
              <IconMessageQuestion />
            </span>
          ) : signal === "unread" ? (
            <span className="rail-unread" />
          ) : null}
        </RailOrb>
        <span className="rail-label">{name}</span>
      </BotChatLink>
    </RailHint>
  );
}

/**
 * A group's heading, on the rail and in the phone's Bots list: its fold toggle, the caption the
 * orbs-only rail shows, a grip, and its options. `rowId` names its Bots' rows, which the toggle
 * controls.
 */
export function GroupHeading({
  group,
  sortable,
  listId,
  rowId = (botId) => `rail-bot-${botId}`,
  onFold,
  onCaption,
  onOptions,
}: {
  group: BotGroup;
  sortable: boolean;
  listId: string;
  rowId?: (botId: string) => string;
  onFold: () => void;
  onCaption: () => void;
  onOptions: (button: HTMLElement) => void;
}) {
  const count = group.bots.length;
  const keys = sortable ? "Alt+ArrowUp Alt+ArrowDown" : undefined;
  return (
    <div
      className="rail-group"
      data-group={group.id}
      data-sortable={sortable ? "" : undefined}
    >
      <button
        aria-controls={group.bots.map((bot) => rowId(bot.botId)).join(" ")}
        aria-description={`${count} ${count === 1 ? "bot" : "bots"}`}
        aria-expanded={!group.folded}
        aria-keyshortcuts={keys}
        aria-label={group.name}
        className="rail-group-toggle"
        onClick={onFold}
        title={group.name}
        type="button"
      >
        <IconChevronDown aria-hidden="true" />
        <bdi>{group.name}</bdi>
        <small aria-hidden="true">{count}</small>
      </button>
      <button
        aria-controls={listId}
        aria-expanded={false}
        aria-keyshortcuts={keys}
        aria-label={`${group.name}, show bot names`}
        className="rail-group-caption"
        onClick={onCaption}
        title={group.name}
        type="button"
      >
        <bdi
          data-single={/\s/u.test(group.name) ? undefined : ""}
          data-wide={/\S{9}/u.test(group.name) ? "" : undefined}
        >
          {group.name}
        </bdi>
      </button>
      <button
        aria-label={`Reorder ${group.name}`}
        className="rail-group-grip"
        tabIndex={-1}
        type="button"
      >
        <ListIcon.grip aria-hidden="true" />
      </button>
      <button
        aria-haspopup="menu"
        aria-label={`Options for ${group.name}`}
        className="rail-group-options"
        onClick={(event) => onOptions(event.currentTarget)}
        title={`Options for ${group.name}`}
        type="button"
      >
        <IconDots aria-hidden="true" />
      </button>
    </div>
  );
}

/**
 * THE LIST SHOWS WHOLE ROWS AT REST, AT EVERY WINDOW HEIGHT.
 *
 * The list takes the room between Inbox and the rail's actions and scrolls the rest, with a fade at
 * the edge that has more (the design: "Scroll at the rail edge without including fixed controls in
 * the list"; Slack's and Discord's rails scroll the same way). Left to the room it was given, its box
 * ended wherever the window did, and in a short window it cut an orb in half above Show bot names
 * (460 high, in the new design's end-to-end run, 1 Jan 2027). So its height is held to the end of the
 * last row that fits whole: measured at every change of the rail's height or of the rows (names
 * opening, a group folding, a Bot made), never a fixed count. Not while a Bot is carried: the list
 * keeps its box under the pointer.
 */
function useWholeRows(listRef: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const list = listRef.current;
    const rail = list?.parentElement;
    if (!list || !rail) return;
    const fit = () => {
      if (list.hasAttribute("data-reordering")) return;
      // The room the rail gives the list, read with nothing held.
      list.style.maxHeight = "";
      const room = list.clientHeight;
      if (list.scrollHeight <= room) return;
      const padBottom = Number.parseFloat(getComputedStyle(list).paddingBottom);
      let end = 0;
      for (const row of list.children) {
        if (!(row instanceof HTMLElement) || row.offsetHeight === 0) continue;
        if (getComputedStyle(row).position === "absolute") continue;
        const bottom = row.offsetTop + row.offsetHeight + padBottom;
        // The rest of the column is below the first row that doesn't fit.
        if (bottom > room) break;
        end = Math.max(end, bottom);
      }
      // With room for no whole row, the part of one that fits is better than none.
      if (end > 0) list.style.maxHeight = `${end}px`;
    };
    fit();
    const sizes = new ResizeObserver(fit);
    sizes.observe(rail);
    const watchRows = () => {
      for (const row of list.children) sizes.observe(row);
    };
    watchRows();
    const rows = new MutationObserver(() => {
      watchRows();
      fit();
    });
    rows.observe(list, { childList: true });
    return () => {
      sizes.disconnect();
      rows.disconnect();
      list.style.maxHeight = "";
    };
  }, [listRef]);
}

/** The list fades at an edge with more beyond it: 18px at the top, 22px at the bottom. */
function useEdgeFades(listRef: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const edges = () => {
      list.toggleAttribute("data-more-above", list.scrollTop > 1);
      list.toggleAttribute(
        "data-more-below",
        list.scrollHeight - list.clientHeight - list.scrollTop > 1,
      );
    };
    edges();
    const observer = new ResizeObserver(edges);
    observer.observe(list);
    for (const child of list.children) observer.observe(child);
    list.addEventListener("scroll", edges, { passive: true });
    const mutations = new MutationObserver(edges);
    mutations.observe(list, { childList: true });
    return () => {
      observer.disconnect();
      mutations.disconnect();
      list.removeEventListener("scroll", edges);
    };
  }, [listRef]);
}

/**
 * The chosen Bot stays above the bottom fade (21px) and below the top one (16px) as names open and
 * the window changes, without taking focus. A Bot in a folded group shows by its heading.
 */
function useKeepSelectedInView(
  listRef: React.RefObject<HTMLDivElement | null>,
  selected: string | null,
  namesOpen: boolean,
) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: names opening or closing moves every row, so the fit is run again
  useEffect(() => {
    const fit = () => {
      const list = listRef.current;
      if (!list || !selected || list.scrollHeight <= list.clientHeight) return;
      if (list.hasAttribute("data-reordering")) return;
      const active = list.querySelector<HTMLElement>(
        `[data-bot-row="${CSS.escape(selected)}"]`,
      );
      const row = active?.offsetHeight
        ? active
        : list.querySelector<HTMLElement>(
            `[data-group="${CSS.escape(active?.dataset.section ?? "")}"]`,
          );
      if (!row?.offsetHeight) return;
      const view = list.getBoundingClientRect();
      const box = row.getBoundingClientRect();
      if (box.bottom > view.bottom - 21)
        list.scrollTop += box.bottom - view.bottom + 21;
      else if (box.top < view.top + 16)
        list.scrollTop -= view.top - box.top + 16;
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [listRef, selected, namesOpen]);
}
