import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import { ORGANIZATION_ID } from "../api";
import { unhideBot } from "../api/generated/bots/bots";
import { BotOrb, Icon, Text } from "../components";
import { coordinatorBotIds, hiddenListedBots } from "../coordinator";
import { IconChevronRight } from "../icons";
import { KINDS, queries } from "../queries";
import { readAgain } from "../query-client";
import { HIDDEN_BOTS_WORDS } from "../shared-copy/bot-list-words";
import { useLoad } from "../use-load";
import type { RowBot } from "./bot-row";
import { orderQueries } from "./queries";
import { announce } from "./use-order-actions";

/** What the person heard once a Bot is back, in the design's words (its notice after Show). */
export const SHOWN_AGAIN = "Back on your Bots list.";

/**
 * The Bots the person hid, as the Hidden section draws them ({@link hiddenListedBots}): undefined until they are read.
 * The tab reads it too, so its empty state never says "No Bots yet" to someone who hid theirs.
 */
export function useHiddenBots(
  signedIn: boolean,
  redesign: boolean,
): { bots: RowBot[] | undefined; refresh: () => Promise<unknown> } {
  const hidden = useLoad(orderQueries.hiddenBots(), signedIn);
  const chief = useLoad(queries.chiefOfStaff(), signedIn && redesign);
  const coordinator = chief.data?.chiefOfStaff;
  // A read that failed shows no section rather than holding the tab's empty state back.
  const failed = Boolean(hidden.error);
  const bots = useMemo(
    () =>
      hidden.data
        ? hiddenListedBots(
            hidden.data,
            redesign,
            coordinatorBotIds(coordinator),
          )
        : failed
          ? []
          : undefined,
    [hidden.data, failed, redesign, coordinator],
  );
  return { bots, refresh: hidden.refresh };
}

/**
 * The foot of the Bots tab in the new design (the handoff's `.hiddenBots`, under the phone's Bots list): the Bots the
 * person hid from their own list, folded away under "Hidden · N", each with Show, which puts it back on the list
 * through unhideBot, the operation the Bot's own page (its Hidden switch) and the web app use. Pressing a hidden Bot
 * opens its chat, as a row above does. Nothing shows while the person has hidden nothing.
 */
export function HiddenBots({
  bots,
  onOpen,
  onError,
}: {
  /** {@link useHiddenBots}. */
  bots: readonly RowBot[];
  onOpen: (botId: string) => void;
  /** Show was refused: the server's words, for the tab's notice. */
  onError: (message: string) => void;
}) {
  const [showing, setShowing] = useState<string | null>(null);
  const show = async (bot: RowBot) => {
    if (showing) return;
    setShowing(bot.id);
    try {
      await unhideBot(ORGANIZATION_ID, bot.id);
      // The Bot leaves this section and joins the list above: every list of the person's Bots is read again.
      readAgain(KINDS.bots);
      announce(SHOWN_AGAIN);
    } catch (error) {
      onError(
        error instanceof Error && error.message
          ? error.message
          : `Couldn't show ${bot.name}.`,
      );
    } finally {
      setShowing(null);
    }
  };
  return (
    <HiddenBotsSection
      bots={bots}
      showing={showing}
      onOpen={onOpen}
      onShow={(bot) => void show(bot)}
    />
  );
}

/**
 * The section as it draws, from its Bots: folded at first, as the design's `<details>` is. The design's values on a
 * phone: 12 above it and 4 in at each side; the heading 44 tall, 8 in, 14 at 520 in the muted colour, with a 15 chevron
 * 8 before the words that turns a quarter when open; each row the Bot's 24 orb, 12 before its name at 15 and 510, 48
 * tall with 11 and 10 around it; Show 6 after it, at least 52 wide and 44 tall, 14 at 510 in the muted colour, with a
 * 1 rule around it and the design's 3 corners.
 */
export function HiddenBotsSection({
  bots,
  showing,
  startOpen = false,
  onOpen,
  onShow,
}: {
  bots: readonly RowBot[];
  /** The Bot whose Show is on its way. */
  showing?: string | null;
  startOpen?: boolean;
  onOpen: (botId: string) => void;
  onShow: (bot: RowBot) => void;
}) {
  const [open, setOpen] = useState(startOpen);
  if (!bots.length) return null;
  return (
    <View style={{ marginTop: 12, marginHorizontal: 4 }}>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen(!open)}
        className="flex-row items-center"
        style={{ minHeight: 44, paddingHorizontal: 8, gap: 8 }}
      >
        <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
          <Icon icon={IconChevronRight} size={15} color="accent-muted" />
        </View>
        <Text tone="muted" weight={520} className="text-[14px] leading-[20px]">
          {HIDDEN_BOTS_WORDS.heading(bots.length)}
        </Text>
      </Pressable>
      {open
        ? bots.map((bot) => {
            const busy = showing === bot.id;
            return (
              <View
                key={bot.id}
                className="flex-row items-center"
                style={{ gap: 6 }}
              >
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={bot.name}
                  onPress={() => onOpen(bot.id)}
                  className="min-w-0 flex-1 flex-row items-center rounded-[3px] active:bg-fill"
                  style={{
                    minHeight: 48,
                    paddingVertical: 11,
                    paddingHorizontal: 10,
                    gap: 12,
                  }}
                >
                  <BotOrb
                    seed={bot.avatarSeed ?? null}
                    finish={bot.finish}
                    name={bot.name}
                    size={24}
                  />
                  <Text
                    numberOfLines={1}
                    weight={510}
                    className="min-w-0 flex-1 text-[15px] leading-[22.5px]"
                  >
                    {bot.name}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={HIDDEN_BOTS_WORDS.showBot(bot.name)}
                  accessibilityState={{ disabled: busy, busy }}
                  disabled={busy}
                  onPress={() => onShow(bot)}
                  className="items-center justify-center rounded-[3px] border border-border active:bg-fill"
                  style={{
                    minWidth: 52,
                    minHeight: 44,
                    paddingVertical: 7,
                    paddingHorizontal: 11,
                    opacity: busy ? 0.5 : 1,
                  }}
                >
                  <Text
                    tone="muted"
                    weight={510}
                    className="text-[14px] leading-[20px]"
                  >
                    {HIDDEN_BOTS_WORDS.show}
                  </Text>
                </Pressable>
              </View>
            );
          })
        : null}
    </View>
  );
}
