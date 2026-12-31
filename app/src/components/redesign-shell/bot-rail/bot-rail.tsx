import { useMutation } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import {
  type KeyboardEvent,
  type MouseEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  IconChevronDown,
  IconChevronRight,
  IconDots,
  IconFolder,
  IconHome,
  IconInbox,
  IconMessageQuestion,
  IconPlus,
  IconSelector,
} from "@/components/icons";
import { toast } from "@/components/ui/toast";
import { setAgentPinnedMutationOptions } from "@/lib/agents/mutations";
import { finishAttributes } from "@/lib/finish";
import { useInboxCount } from "@/lib/inbox/queries";
import { failureSaid } from "@/lib/load-failure";
import { useOpenMainChat } from "@/lib/main-chat/mutations";
import {
  placeBotMutationOptions,
  updateBotGroupMutationOptions,
} from "@/lib/sidebar-layout/mutations";
import { botOrderKeys } from "@/lib/sidebar-layout/queries";
import {
  applyGroupMove,
  applyPlace,
  botMoveMessage,
  dropRequest,
  groupMoveMessage,
  groupMoveRequest,
  groupStepRequest,
  groups,
  type RailDrop,
  railSignalLabel,
  stepRequest,
  type TopUnit,
  topUnits,
} from "@/lib/sidebar-layout/rail-order";
import type {
  BotGroup,
  PlaceBotInOrderRequest,
} from "@/lib/sidebar-layout/types";
import { queryClient } from "@/query-client";
import { useShell } from "../shell-state";
import { type GroupEditing, GroupEditor, RemoveGroup } from "./group-editor";
import { createRailDrag, type Held, type RailDrag } from "./rail-drag";
import { RailFooter } from "./rail-footer";
import { RailHint, RailHints } from "./rail-hint";
import { RailMenu, type RailMenuActions, type RailMenuFor } from "./rail-menu";
import { type RailModel, useRailModel } from "./rail-model";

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
  const place = useMutation(placeBotMutationOptions(queryClient));
  const update = useMutation(updateBotGroupMutationOptions(queryClient));
  const pin = useMutation(setAgentPinnedMutationOptions(queryClient));
  const [menu, setMenu] = useState<RailMenuFor | null>(null);
  const [editing, setEditing] = useState<GroupEditing | null>(null);
  const [removing, setRemoving] = useState<BotGroup | null>(null);
  const [carrying, setCarrying] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const ungroupRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<RailDrag | null>(null);
  const focusAfter = useRef<{ kind: "bot" | "group"; id: string } | null>(null);
  const listId = useId();
  const { order, arrangeable, nameOf } = model;
  // Inbox's badge is the number its For review tab shows, so the two always agree; the Bots' asks
  // stand in only until the list has been read.
  const forReview = useInboxCount() ?? model.forReview;
  const namesOpen = shell.namesOpen;

  // Inbox is current on its list and on a finding's page under it.
  const destination =
    pathname === "/"
      ? "home"
      : pathname === "/inbox" || pathname.startsWith("/inbox/")
        ? "inbox"
        : null;
  const selectedBot =
    /^\/(bot|channel|group)(\/|$)/.test(pathname) && shell.scope.kind === "bot"
      ? shell.scope.botId
      : null;

  // Hints rest for a moment after a move, so one doesn't open over the row that just moved.
  const rest = useCallback(() => {
    setQuiet(true);
    window.setTimeout(() => setQuiet(false), 200);
  }, []);

  const refused = useCallback((error: Error) => {
    dragRef.current?.flush();
    toast.add({ title: failureSaid(error), type: "error" });
  }, []);

  const placeBot = useCallback(
    (botId: string, request: PlaceBotInOrderRequest, message?: string) => {
      const after = applyPlace(order, botId, request);
      shell.announce(message ?? botMoveMessage(order, after, botId, nameOf));
      place.mutate({ botId, request }, { onError: refused });
    },
    [order, nameOf, place, refused, shell],
  );

  const moveGroup = useCallback(
    (groupId: string, request: Parameters<typeof applyGroupMove>[2]) => {
      shell.announce(
        groupMoveMessage(applyGroupMove(order, groupId, request), groupId),
      );
      update.mutate({ groupId, request }, { onError: refused });
    },
    [order, refused, shell, update],
  );

  const actions: RailMenuActions = useMemo(
    () => ({
      stepBot(botId, direction) {
        const request = stepRequest(order, botId, direction, namesOpen);
        if (!request) return;
        focusAfter.current = { kind: "bot", id: botId };
        rest();
        placeBot(botId, request);
      },
      pin(botId, pinned) {
        pin.mutate(
          { agentId: botId, pinned },
          {
            onSuccess: () => {
              void queryClient.invalidateQueries({
                queryKey: botOrderKeys.all,
              });
            },
            onError: refused,
          },
        );
        shell.announce(`${nameOf(botId)} ${pinned ? "pinned" : "unpinned"}`);
      },
      moveTo(botId, groupId) {
        focusAfter.current = { kind: "bot", id: botId };
        placeBot(
          botId,
          groupId === null ? { groupId: null, before: null } : { groupId },
          groupId === null
            ? `${nameOf(botId)} removed from group`
            : `${nameOf(botId)} moved to ${groups(order).find((g) => g.id === groupId)?.name ?? ""}`,
        );
      },
      newGroup(seed) {
        setEditing({ kind: "new", seed: seed ?? undefined });
      },
      stepGroup(groupId, direction) {
        const request = groupStepRequest(order, groupId, direction);
        if (!request) return;
        focusAfter.current = { kind: "group", id: groupId };
        rest();
        moveGroup(groupId, request);
      },
      editGroup(groupId) {
        setEditing({ kind: "edit", groupId });
      },
      removeGroup(groupId) {
        const group = groups(order).find((g) => g.id === groupId);
        if (group) setRemoving(group);
      },
    }),
    [order, namesOpen, nameOf, placeBot, moveGroup, pin, refused, rest, shell],
  );

  const fold = (group: BotGroup) =>
    update.mutate(
      { groupId: group.id, request: { folded: !group.folded } },
      { onError: refused },
    );

  const unfoldAndShow = (group: BotGroup) => {
    if (group.folded)
      update.mutate(
        { groupId: group.id, request: { folded: false } },
        { onError: refused },
      );
    focusAfter.current = { kind: "group", id: group.id };
    shell.setNamesOpen(true);
  };

  // The drag, on the list itself, reading the rail as it is at each press.
  const latest = useRef({
    model,
    namesOpen,
    editing,
    menu,
    placeBot,
    moveGroup,
  });
  latest.current = { model, namesOpen, editing, menu, placeBot, moveGroup };
  useEffect(() => {
    const list = listRef.current;
    if (!list || !arrangeable) return;
    const drag = createRailDrag(list, {
      compact: () => !latest.current.namesOpen,
      busy: () =>
        latest.current.editing !== null ||
        document.querySelector("[role=dialog]") !== null,
      ungroupTarget: () => ungroupRef.current,
      nameOf: (id) => latest.current.model.nameOf(id),
      colorOf: (id) => colorOf(list, id),
      order: () => latest.current.model.source ?? latest.current.model.order,
      onLift: () => setCarrying(true),
      onEnd: () => {
        setCarrying(false);
        rest();
      },
      announce: (message) => shell.announce(message),
      onDrop: (botId, drop: RailDrop) => {
        const now = latest.current.model;
        const request = dropRequest(now.order, botId, drop);
        if (!request) return drag.flush();
        latest.current.placeBot(
          botId,
          request,
          drop.kind === "sort" && drop.outside
            ? `${now.nameOf(botId)} moved to the end of the list`
            : undefined,
        );
      },
      onPair: (target: string, botId: string, held: Held) => {
        const anchor = list.querySelector<HTMLElement>(
          `[data-bot-row="${CSS.escape(target)}"]`,
        );
        setEditing({ kind: "pair", bots: [target, botId], held, anchor });
      },
      onGroupDrop: (groupId: string, over: TopUnit, before: boolean) => {
        const now = latest.current.model;
        const request = groupMoveRequest(now.order, groupId, over, before);
        if (!request) return drag.flush();
        latest.current.moveGroup(groupId, request);
      },
    });
    dragRef.current = drag;
    return () => {
      drag.dispose();
      dragRef.current = null;
    };
  }, [arrangeable, rest, shell]);

  // A drop's rows spring into place once the rail draws the order it asked for.
  useLayoutEffect(() => {
    dragRef.current?.orderDrawn(model.source ?? model.order);
    const moved = focusAfter.current;
    if (!moved || !listRef.current) return;
    const target =
      moved.kind === "bot"
        ? listRef.current.querySelector<HTMLElement>(
            `[data-bot-row="${CSS.escape(moved.id)}"]`,
          )
        : listRef.current.querySelector<HTMLElement>(
            `[data-group="${CSS.escape(moved.id)}"] ${namesOpen ? ".rail-group-toggle" : ".rail-group-caption"}`,
          );
    if (target && document.activeElement !== target) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: "nearest" });
    }
    focusAfter.current = null;
  }, [model.source, model.order, namesOpen]);

  useEdgeFades(listRef);
  useKeepSelectedInView(listRef, selectedBot, namesOpen);

  const openMenu = (kind: "bot" | "group", id: string, row: HTMLElement) => {
    if (dragRef.current?.active()) return;
    setMenu({ kind, id, row });
  };

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Element) || dragRef.current?.active()) return;
    if (event.ctrlKey || event.metaKey) return;
    const arrow =
      event.key === "ArrowUp" ? -1 : event.key === "ArrowDown" ? 1 : 0;
    const heading = event.target.closest<HTMLElement>(
      "[data-sortable][data-group]",
    );
    if (heading && event.altKey && arrow && arrangeable) {
      event.preventDefault();
      event.stopPropagation();
      actions.stepGroup(heading.dataset.group ?? "", arrow);
      return;
    }
    const row = event.target.closest<HTMLElement>("[data-bot-row]");
    if (!row) return;
    const botId = row.dataset.botRow ?? "";
    if (
      event.key === "ContextMenu" ||
      (event.shiftKey && event.key === "F10")
    ) {
      event.preventDefault();
      event.stopPropagation();
      openMenu("bot", botId, row);
      return;
    }
    if (event.altKey && arrow && arrangeable) {
      event.preventDefault();
      event.stopPropagation();
      actions.stepBot(botId, arrow);
    }
  };

  const onListContextMenu = (event: MouseEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Element)) return;
    const row = event.target.closest<HTMLElement>("[data-bot-row]");
    const heading = event.target.closest<HTMLElement>("[data-group]");
    if (!row && !(heading && arrangeable)) return;
    event.preventDefault();
    if (row) openMenu("bot", row.dataset.botRow ?? "", row);
    else if (heading) openMenu("group", heading.dataset.group ?? "", heading);
  };

  const units = topUnits(order);
  const sortableGroups = arrangeable && units.length > 1;
  const hintsOn = !namesOpen && !shell.small && !carrying && !quiet;
  const inboxTitle = forReview ? `Inbox · ${forReview} for review` : "Inbox";

  return (
    <nav
      aria-label="Bots"
      className="bot-rail"
      data-names={namesOpen ? "" : undefined}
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
            aria-label="Inbox"
            className="rail-destination"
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
          onContextMenu={onListContextMenu}
          onKeyDown={onListKeyDown}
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
                onFold={() => fold(group)}
                onOptions={(button) => openMenu("group", group.id, button)}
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
              <IconFolder />
              <span>Ungroup</span>
            </div>
          </div>
          <RailHint label="New Bot">
            <Link
              aria-label="New Bot"
              className="rail-add"
              id="addBot"
              search={{ new: true }}
              to="/bots"
            >
              <span aria-hidden="true" className="rail-disc">
                <IconPlus />
              </span>
              <span className="rail-label">New bot</span>
            </Link>
          </RailHint>
        </div>
        <RailFooter />
      </RailHints>
      <RailMenu
        actions={actions}
        menu={menu}
        model={model}
        namesOpen={namesOpen}
        onClose={() => setMenu(null)}
        phone={shell.small}
      />
      {editing ? (
        <GroupEditor
          editing={editing}
          // A new pair's editor is keyed to its pair, so a second drop starts it anew.
          key={editing.kind === "pair" ? editing.bots.join() : editing.kind}
          model={model}
          onClose={() => setEditing(null)}
          onSaved={(group, made) => {
            shell.announce(`${group.name} ${made ? "created" : "updated"}`);
            focusAfter.current = { kind: "group", id: group.id };
            if (made && editing.kind !== "pair" && !namesOpen && !shell.small)
              shell.setNamesOpen(true);
          }}
        />
      ) : null}
      {removing ? (
        <RemoveGroup
          group={removing}
          onClose={() => setRemoving(null)}
          onRemoved={(group) => shell.announce(`${group.name} removed`)}
        />
      ) : null}
    </nav>
  );
}

/** A Bot's colour as its row draws it, in its finish and the current theme. */
function colorOf(list: HTMLElement, botId: string): string {
  const row = list.querySelector<HTMLElement>(
    `[data-bot-row="${CSS.escape(botId)}"]`,
  );
  return row ? getComputedStyle(row).getPropertyValue("--bot").trim() : "";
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
}: {
  botId: string;
  model: RailModel;
  selected: boolean;
  arrangeable: boolean;
  section?: string;
  folded?: boolean;
  afterGroup?: boolean;
  onOpen: (botId: string) => void;
}) {
  const profile = model.profiles.get(botId);
  const signal = model.signals.get(botId) ?? "idle";
  const name = profile?.name ?? "";
  const description = railSignalLabel(signal) || undefined;
  return (
    <RailHint label={name}>
      <button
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
        id={`rail-bot-${botId}`}
        onClick={() => onOpen(botId)}
        type="button"
        {...finishAttributes(profile?.avatarSeed ?? botId)}
      >
        <span aria-hidden="true" className="rail-orb">
          <BotOrb name={name} seed={profile?.avatarSeed ?? botId} size={28} />
          {signal === "input" ? (
            <span className="rail-notice">
              <IconMessageQuestion />
            </span>
          ) : signal === "unread" ? (
            <span className="rail-unread" />
          ) : null}
        </span>
        <span className="rail-label">{name}</span>
      </button>
    </RailHint>
  );
}

function GroupHeading({
  group,
  sortable,
  listId,
  onFold,
  onCaption,
  onOptions,
}: {
  group: BotGroup;
  sortable: boolean;
  listId: string;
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
        aria-controls={group.bots
          .map((bot) => `rail-bot-${bot.botId}`)
          .join(" ")}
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
        <IconSelector aria-hidden="true" />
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
