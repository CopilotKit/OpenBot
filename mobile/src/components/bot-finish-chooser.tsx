import { type ReactNode, useState } from "react";
import { AccessibilityInfo, View } from "react-native";
import { ORGANIZATION_ID } from "../api";
import { updateBot } from "../api/generated/bots/bots";
import type { Bot } from "../api/generated/model";
import { botUpdate } from "../bot-settings";
import { type FinishName, finishNamed } from "../finishes";
import { botFinish } from "../orb-palette";
import { KINDS } from "../queries";
import { queryClient } from "../query-client";
import { BotOrb } from "./bot-orb";
import { FinishPicker, FinishPickerTrigger } from "./finish-picker";
import { Text } from "./text";

/**
 * A Bot's orb at the top of its page, and in the new design, for whoever may change the Bot, the button that opens
 * the palette of finishes under it, as the web app's Bot settings (bot-settings-panel.tsx): a finish is saved the
 * moment it is chosen (updateBot's `finish`), for everybody who sees the Bot, and the orb shows it at once; if the
 * save fails, the orb goes back and the error is the host's to show. Anyone else sees the orb alone. With the new
 * design off, today's orb, unchanged.
 */
export function BotFinishChooser({
  bot,
  redesign,
  partial,
  size,
  run,
  onSaved,
  beside,
}: {
  /** What sits beside the orb, in a row, with the palette under both; without it, the orb alone, centred. */
  beside?: ReactNode;
  /** The Bot, or undefined while it loads: then the neutral orb. */
  bot: Bot | undefined;
  redesign: boolean;
  /** The server's `partialBotChanges`; undefined while it loads, and no change is sent until it is known. */
  partial: boolean | undefined;
  size: number;
  /** The host's action runner, which shows a failure. */
  run: (key: string, work: () => Promise<void>) => Promise<unknown>;
  onSaved: () => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  // The finish chosen and being saved: the orb shows it until the Bot is read again.
  const [saving, setSaving] = useState<FinishName | null>(null);
  const name = bot?.name || "Bot";
  if (!bot || !redesign || !bot.canManage) {
    const orb = (
      <BotOrb
        seed={bot?.avatarSeed ?? null}
        finish={bot?.finish}
        name={name}
        size={size}
      />
    );
    return beside ? (
      <View className="flex-row items-center gap-3 self-stretch">
        {orb}
        {beside}
      </View>
    ) : (
      orb
    );
  }
  const finish = saving ?? bot.finish ?? null;
  const current = botFinish(bot.avatarSeed, finish).finish.name;
  const choose = (next: FinishName) => {
    if (next === current) {
      setOpen(false);
      return;
    }
    if (partial === undefined) return;
    setSaving(next);
    // Said aloud as the web app says it: "Growth Analyst · Coral".
    AccessibilityInfo.announceForAccessibility(
      `${bot.name} · ${finishNamed(next)?.label ?? next}`,
    );
    void run("finish", async () => {
      try {
        await updateBot(
          ORGANIZATION_ID,
          bot.id,
          botUpdate(bot, { finish: next }, partial),
        );
        await Promise.all([
          onSaved(),
          queryClient.invalidateQueries({ queryKey: KINDS.bots }),
        ]);
      } finally {
        setSaving(null);
      }
    });
  };
  const trigger = (
    <FinishPickerTrigger
      seed={bot.avatarSeed}
      finish={finish}
      name={name}
      size={size}
      expanded={open}
      onToggle={() => setOpen((was) => !was)}
    />
  );
  return (
    <View
      className={
        beside ? "gap-3 self-stretch" : "items-center gap-3 self-stretch"
      }
    >
      {beside ? (
        <View className="flex-row items-center gap-3">
          {trigger}
          {beside}
        </View>
      ) : (
        trigger
      )}
      {open ? <FinishPicker value={current} onChoose={choose} /> : null}
    </View>
  );
}

/**
 * The top of a Bot's page in the new design, as the design draws it (the web app's Bot settings intro): the orb, small,
 * beside its name and the line under it, and the palette under them for whoever may change the Bot.
 */
export function BotIntro({
  bot,
  partial,
  run,
  onSaved,
}: {
  bot: Bot | undefined;
  partial: boolean | undefined;
  run: (key: string, work: () => Promise<void>) => Promise<unknown>;
  onSaved: () => Promise<unknown>;
}) {
  const words = (
    <View className="min-w-0 flex-1">
      <Text
        accessibilityRole="header"
        weight={570}
        className="text-[15px] leading-[21px]"
      >
        {bot?.name || " "}
      </Text>
      {bot?.title ? (
        <Text
          tone="muted"
          numberOfLines={3}
          className="mt-[3px] text-[15px] leading-[22px]"
        >
          {bot.title}
        </Text>
      ) : null}
    </View>
  );
  return (
    <BotFinishChooser
      bot={bot}
      redesign
      partial={partial}
      size={INTRO_ORB}
      run={run}
      onSaved={onSaved}
      beside={words}
    />
  );
}

/** The orb's size at the top of a Bot's page in the new design, as the web app's Bot settings draws it. */
const INTRO_ORB = 36;
