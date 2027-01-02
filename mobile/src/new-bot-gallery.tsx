import { useState } from "react";
import { View } from "react-native";
import type { Bot, ModelCatalogue } from "./api/generated/model";
import { BotOrb, FinishPicker, FinishPickerTrigger, Text } from "./components";
import type { FinishName } from "./finishes";
import { type NewBotApp, NewBotForm } from "./new-bot-screen";

/** The person's Bots in the gallery: Ruby and Coral taken, so a new Bot starts in Tangerine. */
const BOTS: Pick<Bot, "name" | "avatarSeed" | "finish">[] = [
  { name: "Growth Analyst", avatarSeed: "growth", finish: "ruby" },
  { name: "Sales", avatarSeed: "sales", finish: "red" },
];

/** A catalogue with two makers' models, as a server with one AI connection answers it. */
const CATALOGUE: ModelCatalogue = {
  provider: "anthropic",
  source: "anthropic",
  exposure: "all",
  default: "claude-sonnet",
  models: [
    { id: "claude-sonnet", label: "Claude Sonnet", vendor: "anthropic" },
    { id: "claude-opus", label: "Claude Opus", vendor: "anthropic" },
    { id: "gpt", label: "GPT", vendor: "openai" },
  ],
  choosable: true,
  listed: true,
  imageModels: [],
  imageModel: null,
};

/** Apps the person could give their Bots: their routines (on from the start), and two of their accounts. */
const GIVEABLE: NewBotApp[] = [
  { id: "routines", title: "Routines", logo: null },
  { id: "gmail", title: "Gmail", logo: null },
  { id: "linear", title: "Linear", logo: null },
];

const OFFERS = { personal: false, isolatedBots: true };

/**
 * The gallery's New Bot in the new design, as the design draws it: About, with its Model and Connectors & computer
 * rows and who can use it, and Create Bot in the finish a new Bot starts in.
 */
export function NewBotGallery() {
  return (
    <NewBotForm
      bots={BOTS}
      offers={OFFERS}
      catalogue={CATALOGUE}
      giveable={GIVEABLE}
      turnedOn={[]}
      busy={false}
      failure=""
      onCreate={() => {}}
      onClose={() => {}}
      autoFocus={false}
    />
  );
}

/** New Bot's Connectors & computer: an app switch for each account, routines on, and the computer of its own. */
export function NewBotResourcesGallery() {
  return (
    <NewBotForm
      bots={BOTS}
      offers={OFFERS}
      catalogue={CATALOGUE}
      giveable={GIVEABLE}
      turnedOn={[]}
      busy={false}
      failure=""
      onCreate={() => {}}
      onClose={() => {}}
      autoFocus={false}
      startStep="resources"
    />
  );
}

/**
 * The top of a Bot's page in the new design: the orb small, beside its name and the line under it, the palette open
 * under them; and, below, the orb somebody else may not change.
 */
export function BotColorGallery() {
  const [finish, setFinish] = useState<FinishName>("red");
  const [open, setOpen] = useState(true);
  return (
    <View className="gap-8">
      <View className="gap-3">
        <View className="flex-row items-center gap-3">
          <FinishPickerTrigger
            seed="growth"
            finish={finish}
            name="Growth Analyst"
            size={36}
            expanded={open}
            onToggle={() => setOpen((was) => !was)}
          />
          <View className="min-w-0 flex-1">
            <Text weight={570} className="text-[15px] leading-[21px]">
              Growth Analyst
            </Text>
            <Text tone="muted" className="mt-[3px] text-[15px] leading-[22px]">
              Signups, activation and retention
            </Text>
          </View>
        </View>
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
        <BotOrb seed="sales" finish="red" name="Sales" size={36} />
        <View className="min-w-0 flex-1">
          <Text weight={570} className="text-[15px] leading-[21px]">
            Sales
          </Text>
          <Text tone="muted" className="mt-[3px] text-[15px] leading-[22px]">
            Somebody else's: the orb alone
          </Text>
        </View>
      </View>
    </View>
  );
}
