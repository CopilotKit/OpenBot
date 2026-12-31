import { type RefObject, useRef } from "react";
import {
  IconArrowDown,
  IconArrowUp,
  IconFolder,
  IconFolders,
  IconPencil,
  IconPin,
  IconPinnedOff,
  IconPlus,
  IconTrash,
} from "@/components/icons";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { formatHotkey } from "@/lib/hotkeys/hotkeys";
import {
  botEntry,
  groupOf,
  groupStepRequest,
  groups,
  stepRequest,
  topUnits,
} from "@/lib/sidebar-layout/rail-order";
import type { RailModel } from "./rail-model";

/** Which row's menu is open, and the row it opened from. */
export type RailMenuFor = {
  kind: "bot" | "group";
  id: string;
  row: HTMLElement;
};

export type RailMenuActions = {
  stepBot: (botId: string, direction: -1 | 1) => void;
  pin: (botId: string, pinned: boolean) => void;
  moveTo: (botId: string, groupId: string | null) => void;
  newGroup: (seed: string | null) => void;
  stepGroup: (groupId: string, direction: -1 | 1) => void;
  editGroup: (groupId: string) => void;
  removeGroup: (groupId: string) => void;
};

/**
 * A row's menu, beside the rail at the row's top, as the design opens it from a right-click, the
 * Menu key, Shift+F10 or a group's Options: a Bot's moves, its pin, and its group; a group's edit,
 * moves and removal. Not modal: the rail stays as it was behind it, and closing it puts focus back on
 * the row.
 */
export function RailMenu({
  menu,
  model,
  namesOpen,
  phone,
  list,
  actions,
  onClose,
}: {
  menu: RailMenuFor | null;
  model: RailModel;
  namesOpen: boolean;
  phone: boolean;
  /** The list the menu's rows are in, where focus goes back to a row drawn again. */
  list: RefObject<HTMLElement | null>;
  actions: RailMenuActions;
  onClose: () => void;
}) {
  const kept = useRef(menu);
  if (menu) kept.current = menu;
  const shown = menu ?? kept.current;
  const top = shown ? offsetIn(shown.row) : 0;
  return (
    <DropdownMenu
      modal={false}
      onOpenChange={(open) => !open && onClose()}
      open={menu !== null}
    >
      <DropdownMenuTrigger
        aria-hidden="true"
        className="rail-menu-anchor"
        nativeButton={false}
        render={<span />}
        style={{ top }}
        tabIndex={-1}
      />
      <DropdownMenuContent
        align="start"
        className="rail-menu w-max min-w-44"
        finalFocus={() =>
          shown?.row.isConnected ? shown.row : rowFor(list.current, shown)
        }
        side="right"
        sideOffset={4}
      >
        {shown?.kind === "bot" ? (
          <BotItems
            actions={actions}
            botId={shown.id}
            model={model}
            namesOpen={namesOpen}
            phone={phone}
          />
        ) : shown ? (
          <GroupItems actions={actions} groupId={shown.id} model={model} />
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The row's top, from the top of the list's frame (the rail, or the phone's list), where the menu lines up. */
function offsetIn(row: HTMLElement): number {
  const rail = row.closest("[data-rail-menu-frame]")?.getBoundingClientRect();
  return Math.round(row.getBoundingClientRect().top - (rail?.top ?? 0));
}

/** The row drawn again for a menu's row: the Bot's grip where it has one, else the row itself. */
function rowFor(
  list: HTMLElement | null,
  menu: RailMenuFor | null,
): HTMLElement | null {
  if (!menu || !list) return null;
  if (menu.kind === "group")
    return list.querySelector<HTMLElement>(
      `[data-group="${CSS.escape(menu.id)}"] button`,
    );
  const row = list.querySelector<HTMLElement>(
    `[data-bot-row="${CSS.escape(menu.id)}"]`,
  );
  return row?.querySelector<HTMLElement>("[data-grip]") ?? row;
}

function BotItems({
  botId,
  model,
  namesOpen,
  phone,
  actions,
}: {
  botId: string;
  model: RailModel;
  namesOpen: boolean;
  phone: boolean;
  actions: RailMenuActions;
}) {
  const { order, arrangeable, profiles } = model;
  const pinned =
    botEntry(order, botId)?.pinned ?? profiles.get(botId)?.pinned === true;
  const up = arrangeable && stepRequest(order, botId, -1, namesOpen) !== null;
  const down = arrangeable && stepRequest(order, botId, 1, namesOpen) !== null;
  const alt = formatHotkey({ key: "", alt: true })[0];
  const current = groupOf(order, botId);
  const all = groups(order);
  return (
    <>
      {up ? (
        <DropdownMenuItem onClick={() => actions.stepBot(botId, -1)}>
          <IconArrowUp />
          Move up
          {phone ? null : (
            <DropdownMenuShortcut>{`${alt} ↑`}</DropdownMenuShortcut>
          )}
        </DropdownMenuItem>
      ) : null}
      {down ? (
        <DropdownMenuItem onClick={() => actions.stepBot(botId, 1)}>
          <IconArrowDown />
          Move down
          {phone ? null : (
            <DropdownMenuShortcut>{`${alt} ↓`}</DropdownMenuShortcut>
          )}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem onClick={() => actions.pin(botId, !pinned)}>
        {pinned ? <IconPinnedOff /> : <IconPin />}
        {pinned ? "Unpin Bot" : "Pin Bot"}
      </DropdownMenuItem>
      {arrangeable ? <DropdownMenuSeparator /> : null}
      {arrangeable && all.length > 0 ? (
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <IconFolder />
            Move to group
            {current ? (
              <DropdownMenuShortcut>{current.name}</DropdownMenuShortcut>
            ) : null}
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="rail-menu">
            {all.map((group) => (
              <DropdownMenuCheckboxItem
                checked={group.id === current?.id}
                key={group.id}
                onCheckedChange={() => {
                  if (group.id !== current?.id) actions.moveTo(botId, group.id);
                }}
              >
                {group.name}
              </DropdownMenuCheckboxItem>
            ))}
            {current ? (
              <DropdownMenuItem onClick={() => actions.moveTo(botId, null)}>
                <IconFolders />
                Remove from group
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => actions.newGroup(botId)}>
              <IconPlus />
              New group
            </DropdownMenuItem>
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      ) : arrangeable ? (
        <DropdownMenuItem onClick={() => actions.newGroup(botId)}>
          <IconPlus />
          New group
        </DropdownMenuItem>
      ) : null}
    </>
  );
}

function GroupItems({
  groupId,
  model,
  actions,
}: {
  groupId: string;
  model: RailModel;
  actions: RailMenuActions;
}) {
  const { order } = model;
  const up = groupStepRequest(order, groupId, -1) !== null;
  const down = groupStepRequest(order, groupId, 1) !== null;
  if (
    !topUnits(order).some(
      (unit) => unit.kind === "group" && unit.id === groupId,
    )
  )
    return null;
  return (
    <>
      <DropdownMenuItem onClick={() => actions.editGroup(groupId)}>
        <IconPencil />
        Edit group
      </DropdownMenuItem>
      {up ? (
        <DropdownMenuItem onClick={() => actions.stepGroup(groupId, -1)}>
          <IconArrowUp />
          Move up
        </DropdownMenuItem>
      ) : null}
      {down ? (
        <DropdownMenuItem onClick={() => actions.stepGroup(groupId, 1)}>
          <IconArrowDown />
          Move down
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuSeparator />
      <DropdownMenuItem
        onClick={() => actions.removeGroup(groupId)}
        variant="destructive"
      >
        <IconTrash />
        Remove group
      </DropdownMenuItem>
    </>
  );
}
