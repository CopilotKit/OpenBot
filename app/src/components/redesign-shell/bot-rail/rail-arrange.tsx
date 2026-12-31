import { useMutation } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import {
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { toast } from "@/components/ui/toast";
import { setAgentPinnedMutationOptions } from "@/lib/agents/mutations";
import { failureSaid } from "@/lib/load-failure";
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
  stepRequest,
  type TopUnit,
} from "@/lib/sidebar-layout/rail-order";
import type {
  BotGroup,
  PlaceBotInOrderRequest,
} from "@/lib/sidebar-layout/types";
import { queryClient } from "@/query-client";
import { useShell } from "../shell-state";
import { type GroupEditing, GroupEditor, RemoveGroup } from "./group-editor";
import { createRailDrag, type Held, type RailDrag } from "./rail-drag";
import { RailMenu, type RailMenuActions, type RailMenuFor } from "./rail-menu";
import type { RailModel } from "./rail-model";

/**
 * ARRANGING A LIST OF BOTS: what the rail and the phone's Bots list share, as the design mounts one
 * order on either list. A Bot moves by dragging it, with Alt+Up and Alt+Down, or from its menu (a
 * right-click, the Menu key, Shift+F10); dropping one Bot on another's orb makes a group of the two;
 * groups move, fold, are named and removed. Every move is written to the person's own order and said
 * to a screen reader, and focus stays on what moved.
 *
 * The caller draws the rows and spreads `onKeyDown` and `onContextMenu` on the list; `overlays` are
 * the menu and the group dialogs, drawn inside the list's frame (`data-rail-menu-frame`).
 */
export type RailArrange = {
  actions: RailMenuActions;
  /** A row's or group's menu, opened from `row` (focus goes back there when it closes). */
  openMenu: (kind: "bot" | "group", id: string, row: HTMLElement) => void;
  /** Fold or unfold a group. */
  setFolded: (group: BotGroup, folded: boolean) => void;
  /** What takes focus once the order is drawn again. */
  focusAfter: RefObject<{ kind: "bot" | "group"; id: string } | null>;
  /** A Bot or group is being carried. */
  carrying: boolean;
  /** Just moved: hints wait a moment, so none opens over the row that moved. */
  quiet: boolean;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  onContextMenu: (event: MouseEvent<HTMLElement>) => void;
  overlays: ReactNode;
};

export function useRailArrange({
  model,
  list,
  namesOpen,
  phone,
  ungroup,
}: {
  model: RailModel;
  list: RefObject<HTMLElement | null>;
  /** Bots' names are shown: always on a phone. */
  namesOpen: boolean;
  /** The phone's Bots list: its grips take the keys and the menu, and nothing is compact. */
  phone: boolean;
  /** Where a grouped Bot is dropped to leave its group, if the list offers one. */
  ungroup?: RefObject<HTMLElement | null>;
}): RailArrange {
  const shell = useShell();
  const place = useMutation(placeBotMutationOptions(queryClient));
  const update = useMutation(updateBotGroupMutationOptions(queryClient));
  const pin = useMutation(setAgentPinnedMutationOptions(queryClient));
  const [menu, setMenu] = useState<RailMenuFor | null>(null);
  const [editing, setEditing] = useState<GroupEditing | null>(null);
  const [removing, setRemoving] = useState<BotGroup | null>(null);
  const [carrying, setCarrying] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const dragRef = useRef<RailDrag | null>(null);
  const focusAfter = useRef<{ kind: "bot" | "group"; id: string } | null>(null);
  const { order, arrangeable, nameOf } = model;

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

  const setFolded = useCallback(
    (group: BotGroup, folded: boolean) =>
      update.mutate(
        { groupId: group.id, request: { folded } },
        { onError: refused },
      ),
    [refused, update],
  );

  // The drag, on the list itself, reading the list as it is at each press.
  const latest = useRef({ model, namesOpen, editing, placeBot, moveGroup });
  latest.current = { model, namesOpen, editing, placeBot, moveGroup };
  useEffect(() => {
    const root = list.current;
    if (!root || !arrangeable) return;
    const drag = createRailDrag(root, {
      phone,
      compact: () => !phone && !latest.current.namesOpen,
      // Something modal is open over the list: the panel the phone's list sits in is not.
      busy: () =>
        latest.current.editing !== null ||
        [...document.querySelectorAll("[role=dialog]")].some(
          (dialog) => !dialog.contains(root),
        ),
      ungroupTarget: () => ungroup?.current ?? null,
      nameOf: (id) => latest.current.model.nameOf(id),
      colorOf: (id) => colorOf(root, id),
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
        const anchor = root.querySelector<HTMLElement>(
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
  }, [arrangeable, list, phone, rest, shell, ungroup]);

  // A drop's rows spring into place once the list draws the order it asked for; what moved keeps focus.
  useLayoutEffect(() => {
    dragRef.current?.orderDrawn(model.source ?? model.order);
    const moved = focusAfter.current;
    const root = list.current;
    if (!moved || !root) return;
    const row =
      moved.kind === "bot"
        ? root.querySelector<HTMLElement>(
            `[data-bot-row="${CSS.escape(moved.id)}"]`,
          )
        : null;
    const target =
      moved.kind === "bot"
        ? (row?.querySelector<HTMLElement>("[data-grip]") ?? row)
        : root.querySelector<HTMLElement>(
            `[data-group="${CSS.escape(moved.id)}"] ${namesOpen ? ".rail-group-toggle" : ".rail-group-caption"}`,
          );
    if (target && document.activeElement !== target) {
      target.focus({ preventScroll: true });
      (row ?? target).scrollIntoView({ block: "nearest" });
    }
    focusAfter.current = null;
  }, [model.source, model.order, namesOpen, list]);

  const openMenu = useCallback(
    (kind: "bot" | "group", id: string, row: HTMLElement) => {
      if (dragRef.current?.active()) return;
      setMenu({ kind, id, row });
    },
    [],
  );

  /** The control a Bot's keys and menu belong to: the rail's row, or the phone row's grip. */
  const botControl = (target: Element): HTMLElement | null => {
    const row = target.closest<HTMLElement>("[data-bot-row]");
    if (!row) return null;
    if (!phone) return row;
    return target.closest<HTMLElement>("[data-grip]");
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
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
    const control = botControl(event.target);
    if (!control) return;
    const botId =
      control.closest<HTMLElement>("[data-bot-row]")?.dataset.botRow ?? "";
    if (
      event.key === "ContextMenu" ||
      (event.shiftKey && event.key === "F10")
    ) {
      event.preventDefault();
      event.stopPropagation();
      openMenu("bot", botId, control);
      return;
    }
    if (event.altKey && arrow && arrangeable) {
      event.preventDefault();
      event.stopPropagation();
      actions.stepBot(botId, arrow);
    }
  };

  const onContextMenu = (event: MouseEvent<HTMLElement>) => {
    if (!(event.target instanceof Element)) return;
    const control = botControl(event.target);
    const heading = event.target.closest<HTMLElement>("[data-group]");
    if (!control && !(heading && arrangeable)) return;
    event.preventDefault();
    if (control)
      openMenu(
        "bot",
        control.closest<HTMLElement>("[data-bot-row]")?.dataset.botRow ?? "",
        control,
      );
    else if (heading) openMenu("group", heading.dataset.group ?? "", heading);
  };

  const overlays = (
    <>
      <RailMenu
        actions={actions}
        list={list}
        menu={menu}
        model={model}
        namesOpen={namesOpen}
        onClose={() => setMenu(null)}
        phone={phone || shell.small}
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
    </>
  );

  return {
    actions,
    openMenu,
    setFolded,
    focusAfter,
    carrying,
    quiet,
    onKeyDown,
    onContextMenu,
    overlays,
  };
}

/** A Bot's colour as its row draws it, in its finish and the current theme. */
function colorOf(list: HTMLElement, botId: string): string {
  const row = list.querySelector<HTMLElement>(
    `[data-bot-row="${CSS.escape(botId)}"]`,
  );
  return row ? getComputedStyle(row).getPropertyValue("--bot").trim() : "";
}

/**
 * The Bot whose chat is open, or null: on a Bot's page while the frame is scoped to it. Said with
 * aria-current on its row.
 */
export function useOpenBot(): string | null {
  const shell = useShell();
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  return /^\/(bot|channel|group)(\/|$)/.test(pathname) &&
    shell.scope.kind === "bot"
    ? shell.scope.botId
    : null;
}
