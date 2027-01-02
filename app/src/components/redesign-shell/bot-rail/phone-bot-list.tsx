import { HIDDEN_BOTS_WORDS } from "@openbot/shared/bot-list-words";
import { useMutation, useQuery } from "@tanstack/react-query";
import {
  type ReactElement,
  type RefObject,
  useEffect,
  useId,
  useRef,
} from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  IconChevronRight,
  IconMessage,
  IconMessageQuestion,
  ListIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { setAgentHiddenMutationOptions } from "@/lib/agents/mutations";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { openBotMaker } from "@/lib/bot-maker";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { finishAttributes } from "@/lib/finish";
import { failureSaid } from "@/lib/load-failure";
import { useOpenMainChat } from "@/lib/main-chat/mutations";
import { botOrderKeys } from "@/lib/sidebar-layout/queries";
import { railSignalLabel, topUnits } from "@/lib/sidebar-layout/rail-order";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { BotChatLink } from "../bot-link";
import { useSidePanel } from "../side-panel/side-panel";
import { GroupHeading } from "./bot-rail";
import { useOpenBot, useRailArrange } from "./rail-arrange";
import { type RailModel, useRailModel } from "./rail-model";
import { type OrbWindow, RailOrb, useOrbWindow } from "./rail-orb";

/**
 * THE PHONE'S BOTS LIST: on a phone the Bots tab opens the side panel full screen on the person's
 * Bots, in their own order and groups, as the rail draws them. Each row has a grip, the Bot's orb with
 * its signal, its name over what it is waiting on (Needs your input, Unread messages) or else what it
 * does, a pin when pinned, and a way to its subthreads. Pressing a row opens the Bot's chat.
 *
 * The rows move as the rail's do, with the rail's own drag, keys, menus and group dialogs
 * (`useRailArrange`): a grip only sorts, an orb also pairs, Alt+Up and Alt+Down on a grip step it, and
 * the grip opens its menu. Bots the person hid wait under the list, each with Show.
 */
/**
 * Ungroup, in the tab bar at the foot of this panel (the phone shell passes the bar as the panel's
 * foot): where a Bot carried out of its group is dropped, as the design's `.phoneRoutes .ungroupDrop`.
 * Looked up as the drag starts, since the bar belongs to the shell, not to this list.
 */
const tabBarUngroup: RefObject<HTMLElement | null> = {
  get current() {
    return document.querySelector<HTMLElement>(
      ".side-panel [data-phone-ungroup]",
    );
  },
};

export function PhoneBotList({
  onSubthreads,
}: {
  /** Open the phone's Subthreads on one Bot (useOpenPhoneList passes it, with the phone's head and foot). */
  onSubthreads: (botId: string) => void;
}) {
  const model = useRailModel();
  const panel = useSidePanel();
  const openMainChat = useOpenMainChat();
  const openBot = useOpenBot();
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const arrange = useRailArrange({
    model,
    list: listRef,
    namesOpen: true,
    phone: true,
    ungroup: tabBarUngroup,
  });
  const { order, arrangeable } = model;
  const watchOrb = useOrbWindow(model.profiles.size);
  const sortableGroups = arrangeable && topUnits(order).length > 1;

  // The head's New group button asks the list, which owns the group dialog.
  const { newGroup } = arrange.actions;
  useEffect(() => {
    const ask = () => newGroup(null);
    newGroupAsked.add(ask);
    return () => {
      newGroupAsked.delete(ask);
    };
  }, [newGroup]);

  const open = (botId: string) => {
    panel.close({ focus: false });
    void openMainChat.open(botId);
  };
  const subthreads = onSubthreads;

  const row = (
    { botId, pinned }: { botId: string; pinned: boolean },
    place: { section?: string; folded?: boolean; afterGroup?: boolean },
  ) => (
    <PhoneBotRow
      {...place}
      arrangeable={arrangeable}
      botId={botId}
      current={openBot === botId}
      key={botId}
      model={model}
      onGrip={(grip) => arrange.openMenu("bot", botId, grip)}
      onOpen={open}
      onSubthreads={subthreads}
      pinned={pinned}
      watchOrb={watchOrb}
    />
  );

  return (
    <div className="phone-bots-frame relative" data-rail-menu-frame="">
      {arrange.overlays}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: keys and the context menu reach the grips inside */}
      <div
        className="phone-bots"
        id={listId}
        onContextMenu={arrange.onContextMenu}
        onKeyDown={arrange.onKeyDown}
        ref={listRef}
      >
        {order.entries.map((entry, index) => {
          const afterGroup =
            index > 0 && order.entries[index - 1]?.group !== undefined;
          if (entry.bot) return row(entry.bot, { afterGroup });
          const group = entry.group;
          if (!group) return null;
          return [
            <GroupHeading
              group={group}
              key={`group-${group.id}`}
              listId={listId}
              onCaption={() => arrange.setFolded(group, false)}
              onFold={() => arrange.setFolded(group, !group.folded)}
              onOptions={(button) =>
                arrange.openMenu("group", group.id, button)
              }
              rowId={phoneRowId}
              sortable={sortableGroups}
            />,
            ...group.bots.map((bot) =>
              row(bot, { section: group.id, folded: group.folded }),
            ),
          ];
        })}
      </div>
      <HiddenBots onOpen={open} />
    </div>
  );
}

/** Asks from the head's New group button, heard by the list on screen. */
const newGroupAsked = new Set<() => void>();

/**
 * The Bots list's own controls, for the panel's head: New group, where the person has their own
 * order, and New Bot.
 */
export function PhoneBotListActions() {
  const { arrangeable } = useRailModel();
  return (
    <>
      {arrangeable ? (
        <HeadButton label="New group">
          <Button
            aria-label="New group"
            onClick={() => {
              for (const ask of newGroupAsked) ask();
            }}
            size="icon"
            variant="ghost"
          >
            <ListIcon.newGroup aria-hidden />
          </Button>
        </HeadButton>
      ) : null}
      <HeadButton label="New Bot">
        <Button
          aria-label="New Bot"
          data-new-bot=""
          // Over the list the person is on; only a Bot made goes anywhere.
          onClick={(event) => openBotMaker({ opener: event.currentTarget })}
          size="icon"
          variant="ghost"
        >
          <ListIcon.add aria-hidden />
        </Button>
      </HeadButton>
    </>
  );
}

/** A control in a panel's head, named by its tooltip. */
export function HeadButton({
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

const phoneRowId = (botId: string) => `phone-bot-${botId}`;

/** What a Bot does, in its owner's words, when it has any. */
export function specialty(profile: AgentProfile | undefined): string {
  return profile?.roleDescription.trim() ?? "";
}

function PhoneBotRow({
  botId,
  model,
  current,
  arrangeable,
  section,
  folded,
  afterGroup,
  onOpen,
  onSubthreads,
  onGrip,
  pinned: orderedPin,
  watchOrb,
}: {
  botId: string;
  model: RailModel;
  current: boolean;
  arrangeable: boolean;
  section?: string;
  folded?: boolean;
  afterGroup?: boolean;
  onOpen: (botId: string) => void;
  onSubthreads: (botId: string) => void;
  onGrip: (grip: HTMLElement) => void;
  pinned: boolean;
  watchOrb: OrbWindow;
}) {
  const profile = model.profiles.get(botId);
  const signal = model.signals.get(botId) ?? "idle";
  const name = profile?.name ?? "";
  const detail = railSignalLabel(signal) || specialty(profile);
  const pinned = orderedPin ?? profile?.pinned === true;
  const seed = profile?.avatarSeed ?? null;
  return (
    <div
      className="relative flex items-center hover:bg-accent"
      data-after-group={afterGroup ? "" : undefined}
      data-bot-row={botId}
      data-folded={folded ? "" : undefined}
      data-section={section ?? "other"}
      id={phoneRowId(botId)}
      {...(seed === null ? {} : finishAttributes(seed, profile?.finish))}
    >
      {arrangeable ? (
        <button
          aria-haspopup="menu"
          aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
          aria-label={`Reorder ${name}`}
          className="grid size-11 flex-[0_0_44px] cursor-grab touch-none select-none place-items-center rounded-md text-muted-foreground [-webkit-touch-callout:none] focus-visible:bg-accent focus-visible:text-foreground active:bg-accent active:text-foreground *:pointer-events-none [&_svg]:size-4"
          data-grip=""
          onClick={(event) => onGrip(event.currentTarget)}
          type="button"
        >
          <ListIcon.grip aria-hidden />
        </button>
      ) : null}
      <BotChatLink
        aria-current={current ? "page" : undefined}
        aria-description={
          [detail, pinned ? "Pinned" : ""].filter(Boolean).join(", ") ||
          undefined
        }
        aria-label={name}
        botId={botId}
        className="flex min-h-[42px] w-full min-w-0 flex-1 items-center justify-start gap-3 rounded-md py-[11px] ps-0 pe-1.5 text-left text-15 text-foreground leading-[1.42] phone:min-h-[70px] phone:gap-3.5"
        data-bot-press=""
        onOpen={() => onOpen(botId)}
      >
        <RailOrb
          watch={watchOrb}
          className="rail-orb relative isolate inline-block size-[34px] flex-none leading-none"
        >
          <BotOrb finish={profile?.finish} name={name} seed={seed} size={34} />
          {signal === "input" ? (
            <span className="rail-notice pointer-events-none absolute -top-[9px] -right-2.5 grid size-3 place-items-center text-bot-signal [&_svg]:size-full">
              <IconMessageQuestion />
            </span>
          ) : signal === "unread" ? (
            <span className="rail-unread pointer-events-none absolute -top-[5px] -right-1.5 size-[7px] rounded-full bg-bot" />
          ) : null}
        </RailOrb>
        <span className="block min-w-0 flex-1">
          <b
            className="block truncate font-[560] text-16 leading-[1.5] max-[365px]:text-15"
            dir="auto"
          >
            {name}
          </b>
          {detail ? (
            <small className="phone-bot-detail mt-[3px] block truncate font-[420] text-13 text-muted-foreground leading-[1.4]">
              {detail}
            </small>
          ) : null}
        </span>
        {pinned ? (
          <ListIcon.pin
            aria-hidden
            className="size-[15px] flex-none text-muted-foreground"
            data-pin-mark=""
          />
        ) : null}
      </BotChatLink>
      <button
        aria-label={`Subthreads for ${name}`}
        className="phone-bot-subthreads inline-flex h-11 min-w-11 flex-none items-center justify-center rounded-md text-muted-foreground [&_svg]:size-5"
        onClick={() => onSubthreads(botId)}
        title={`Subthreads for ${name}`}
        type="button"
      >
        <IconMessage aria-hidden />
      </button>
    </div>
  );
}

/**
 * Bots the person hid from their list, folded away under it, each with Show: under the phone's Bots
 * list, and under Explore Bots in Bot settings (rows at the panel's 13.5px there, 15px on a phone).
 */
export function HiddenBots({ onOpen }: { onOpen: (botId: string) => void }) {
  const listed = useListedBot();
  const all = useQuery(agentListQueryOptions(true)).data ?? [];
  const hidden = listed.ready ? all.filter((bot) => listed.shows(bot.id)) : [];
  const show = useMutation(setAgentHiddenMutationOptions(queryClient));
  if (!hidden.length) return null;
  return (
    <details className="group mx-1 mt-3">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-2 font-[520] text-14 text-muted-foreground [&::-webkit-details-marker]:hidden">
        <IconChevronRight
          aria-hidden
          className="size-[15px] group-open:rotate-90"
        />
        {HIDDEN_BOTS_WORDS.heading(hidden.length)}
      </summary>
      {hidden.map((bot) => (
        <div className="flex items-center gap-1.5" key={bot.id}>
          <BotChatLink
            botId={bot.id}
            className="flex min-h-[42px] min-w-0 flex-1 items-center justify-start gap-3 rounded-md px-2.5 py-[11px] text-left text-13.5 text-foreground phone:min-h-12 phone:text-15"
            onOpen={() => onOpen(bot.id)}
            {...finishAttributes(bot.avatarSeed, bot.finish)}
          >
            <span aria-hidden="true" className="flex-none leading-none">
              <BotOrb
                finish={bot.finish}
                name={bot.name}
                seed={bot.avatarSeed}
                size={24}
              />
            </span>
            <b
              className="block min-w-0 flex-1 truncate font-[510] leading-[1.5]"
              dir="auto"
            >
              {bot.name}
            </b>
          </BotChatLink>
          <button
            aria-label={HIDDEN_BOTS_WORDS.showBot(bot.name)}
            className={cn(
              "inline-flex min-h-11 min-w-[52px] items-center justify-center gap-[7px] rounded-md border border-border px-[11px] py-[7px] font-[510] text-14 text-muted-foreground",
              show.isPending && show.variables?.agentId === bot.id
                ? "opacity-50"
                : undefined,
            )}
            disabled={show.isPending && show.variables?.agentId === bot.id}
            onClick={() =>
              show.mutate(
                { agentId: bot.id, hidden: false },
                {
                  onSuccess: () => {
                    void queryClient.invalidateQueries({
                      queryKey: botOrderKeys.all,
                    });
                    toast.add({
                      title: HIDDEN_BOTS_WORDS.shownSaid,
                      type: "success",
                    });
                  },
                  onError: (error) =>
                    toast.add({ title: failureSaid(error), type: "error" }),
                },
              )
            }
            type="button"
          >
            {HIDDEN_BOTS_WORDS.show}
          </button>
        </div>
      ))}
    </details>
  );
}
