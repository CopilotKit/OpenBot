import { BotOrb } from "@/components/agents/bot-orb";
import { IconChevronRight, ListIcon } from "@/components/icons";
import { usePhone } from "@/components/inbox/use-phone";
import {
  HeadButton,
  HiddenBots,
  PhoneBotList,
  PhoneBotListActions,
  specialty,
} from "@/components/redesign-shell/bot-rail/phone-bot-list";
import { useRailModel } from "@/components/redesign-shell/bot-rail/rail-model";
import { useOpenPhoneList } from "@/components/redesign-shell/side-panel/phone-list";
import { useSidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import { Button } from "@/components/ui/button";
import { openBotMaker } from "@/lib/bot-maker";
import { finishAttributes } from "@/lib/finish";
import { useOpenMainChat } from "@/lib/main-chat/mutations";
import { arranged, botEntry } from "@/lib/sidebar-layout/rail-order";

/**
 * EXPLORE BOTS, a page of Bot settings (the design's `bots` panel): the person's Bots in their own
 * order, read as the rail reads them (`useRailModel`), each with its orb, its name over what it does,
 * and a pin when pinned, else a chevron; then the Bots they hid, each with Show (`HiddenBots`).
 * Pressing a Bot opens its chat and closes the panel. The head's New Bot opens New Bot here.
 *
 * On a phone the design draws the phone's own Bots list instead (`PhoneBotList`), with its grips,
 * groups and subthreads, as the Bots tab draws it.
 */
export function ExploreBots() {
  const phone = usePhone();
  const openPhoneList = useOpenPhoneList();
  return (
    <div className="bot-settings" data-page="bots">
      {phone ? (
        <PhoneBotList
          onSubthreads={(botId) => openPhoneList("chats", {}, botId)}
        />
      ) : (
        <ExploreList />
      )}
    </div>
  );
}

function ExploreList() {
  const model = useRailModel();
  const panel = useSidePanel();
  const openMainChat = useOpenMainChat();
  const open = (botId: string) => {
    panel.close({ focus: false });
    void openMainChat.open(botId);
  };
  return (
    <>
      <div className="flex flex-col" data-explore-bots="">
        {arranged(model.order).map((botId) => {
          const profile = model.profiles.get(botId);
          const name = profile?.name ?? "";
          const detail = specialty(profile);
          const pinned =
            botEntry(model.order, botId)?.pinned ?? profile?.pinned === true;
          // Its saved seed; a Bot with no record yet is the neutral orb, in no Bot's finish.
          const seed = profile?.avatarSeed || null;
          return (
            <button
              aria-description={pinned ? "Pinned" : undefined}
              className="flex min-h-[42px] w-full items-center justify-start gap-3 rounded-md px-2.5 py-[11px] text-left text-13.5 text-foreground leading-[1.42] hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2 active:bg-accent"
              data-bot-row={botId}
              key={botId}
              onClick={() => open(botId)}
              type="button"
              {...(seed === null
                ? {}
                : finishAttributes(seed, profile?.finish))}
            >
              <span aria-hidden="true" className="flex-none leading-none">
                <BotOrb
                  finish={profile?.finish ?? null}
                  name={name}
                  seed={seed}
                  size={24}
                />
              </span>
              <span className="block min-w-0 flex-1">
                <b
                  className="block truncate font-[510] leading-[1.5]"
                  dir="auto"
                >
                  {name}
                </b>
                {detail ? (
                  <em className="mt-0.5 block truncate font-[420] text-12 text-muted-foreground not-italic leading-[1.5]">
                    {detail}
                  </em>
                ) : null}
              </span>
              {pinned ? (
                <ListIcon.pin
                  aria-hidden
                  className="size-[15px] flex-none text-muted-foreground"
                  data-pin-mark=""
                />
              ) : (
                <IconChevronRight
                  aria-hidden
                  className="size-[15px] flex-none text-muted-foreground"
                />
              )}
            </button>
          );
        })}
      </div>
      <HiddenBots onOpen={open} />
    </>
  );
}

/** The page's head: New Bot, as the design's `newBot`; on a phone, the phone list's own controls. */
export function ExploreBotsActions() {
  const phone = usePhone();
  if (phone) return <PhoneBotListActions />;
  return (
    <HeadButton label="New Bot">
      <Button
        aria-label="New Bot"
        onClick={(event) => openBotMaker({ opener: event.currentTarget })}
        size="icon"
        variant="ghost"
      >
        <ListIcon.add aria-hidden />
      </Button>
    </HeadButton>
  );
}
