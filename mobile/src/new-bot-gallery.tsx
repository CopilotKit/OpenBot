import { useState } from "react";
import { View } from "react-native";
import type { Bot } from "./api/generated/model";
import { BotOrb, FinishPicker, FinishPickerTrigger, Text } from "./components";
import type { FinishName } from "./finishes";
import { NewBotForm } from "./new-bot-screen";

/** The person's Bots in the gallery: Ruby and Coral taken, so a new Bot starts in Tangerine. */
const BOTS: Pick<Bot, "name" | "avatarSeed" | "finish">[] = [
  { name: "Growth Analyst", avatarSeed: "growth", finish: "ruby" },
  { name: "Sales", avatarSeed: "sales", finish: "red" },
];

/**
 * The gallery's New Bot and finish picker, in the new design: New Bot with its palette open, and a Bot's page header,
 * where whoever may change the Bot opens the palette from its orb and anyone else sees the orb alone.
 */
export function NewBotGallery() {
  return (
    <NewBotForm
      bots={BOTS}
      busy={false}
      failure=""
      onCreate={() => {}}
      startOpen
      autoFocus={false}
    />
  );
}

/** A Bot's page header with the palette open, and the 36-point trigger beside an orb somebody else may not change. */
export function BotColorGallery() {
  const [finish, setFinish] = useState<FinishName>("red");
  const [open, setOpen] = useState(true);
  return (
    <View className="gap-8">
      <View className="items-center gap-3">
        <FinishPickerTrigger
          seed="growth"
          finish={finish}
          name="Growth Analyst"
          size={72}
          expanded={open}
          onToggle={() => setOpen((was) => !was)}
        />
        <Text variant="title">Growth Analyst</Text>
        {open ? (
          <FinishPicker
            value={finish}
            onChoose={(next) =>
              next === finish ? setOpen(false) : setFinish(next)
            }
          />
        ) : null}
      </View>
      <View className="flex-row items-center gap-3">
        <FinishPickerTrigger
          seed="growth"
          finish="gold"
          name="Growth Analyst"
          size={36}
          expanded={false}
          onToggle={() => {}}
        />
        <BotOrb seed="sales" finish="red" name="Sales" size={36} />
        <Text variant="caption" tone="muted">
          Yours to change, and somebody else's
        </Text>
      </View>
    </View>
  );
}
