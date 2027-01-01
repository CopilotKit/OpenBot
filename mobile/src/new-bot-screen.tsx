import { router } from "expo-router";
import { FieldError } from "heroui-native/field-error";
import { Input } from "heroui-native/input";
import { Label } from "heroui-native/label";
import { TextArea } from "heroui-native/text-area";
import { TextField } from "heroui-native/text-field";
import { useMemo, useState } from "react";
import { Pressable, useColorScheme, View } from "react-native";
import type { Bot, CreateBotRequest } from "./api/generated/model";
import { finishPaint } from "./bot-finish";
import {
  FinishPicker,
  FinishPickerTrigger,
  Notice,
  Screen,
  ScrollScreen,
  SheetTitle,
  Text,
} from "./components";
import { type FinishName, finishNamed } from "./finishes";
import { createNewBot } from "./new-bot-apps";
import {
  firstFreeFinish,
  type NewBotErrors,
  newBotRequest,
} from "./new-bot-form";
import { queries } from "./queries";
import { useLoad } from "./use-load";

/** The orb's seed while the Bot is being made: any stable seed, as a chosen finish draws the same whatever it is. */
const NEW_SEED = "new-bot";

/**
 * NEW BOT IN THE NEW DESIGN, the one form every device shows (the web app's bot-maker.tsx): the orb, which opens the
 * palette of finishes; Name; Instructions, optional, which the Bot runs on (the default line when left empty); and
 * Create Bot, in the finish chosen. What it sends is ./new-bot-form.ts; it starts with none of the person's apps
 * (./new-bot-apps.ts). Today's form (app/new-bot.tsx) stays where the new design is off.
 *
 * The fields don't stop typing at their limit: a phone field counts UTF-16 units, not the server's characters, and a
 * hard stop breaks composed input (Korean, Japanese). Create Bot says what is too long instead, in the server's count.
 */
export function NewBotScreen() {
  const bots = useLoad(queries.bots(), true);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  async function create(request: CreateBotRequest) {
    setBusy(true);
    setFailure("");
    try {
      const { bot } = await createNewBot(request);
      router.dismiss();
      router.push({ pathname: "/bot", params: { botId: bot.id } });
    } catch (error) {
      setFailure(
        error instanceof Error
          ? error.message
          : "Couldn't create the Bot. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    // The title stays put above the form: in the form, the keyboard scrolling to Name would cut it off.
    <Screen>
      <SheetTitle title="New Bot" />
      <ScrollScreen className="gap-5">
        <NewBotForm
          bots={bots.data ?? []}
          busy={busy}
          failure={failure}
          onCreate={(request) => void create(request)}
        />
      </ScrollScreen>
    </Screen>
  );
}

/** The form itself, drawn from what it is given: the screen above, and the gallery. */
export function NewBotForm({
  bots,
  busy,
  failure,
  onCreate,
  startOpen = false,
  autoFocus = true,
}: {
  /** The person's Bots: a new one may not take their names, and starts in a colour none of them has. */
  bots: readonly Pick<Bot, "name" | "avatarSeed" | "finish">[];
  busy: boolean;
  failure: string;
  onCreate: (request: CreateBotRequest) => void;
  /** The palette open from the start (the gallery). */
  startOpen?: boolean;
  autoFocus?: boolean;
}) {
  const scheme = useColorScheme();
  const [name, setName] = useState("");
  const [instructions, setInstructions] = useState("");
  // The finish the person chose; until they do, the first colour none of their Bots has.
  const [chosen, setChosen] = useState<FinishName | null>(null);
  const suggested = useMemo(() => firstFreeFinish(bots), [bots]);
  const finish = chosen ?? suggested;
  const [open, setOpen] = useState(startOpen);
  const [errors, setErrors] = useState<NewBotErrors>({});
  const paint = finishPaint(finishNamed(finish), scheme);
  // As on the web, Create Bot waits only while a create is on its way: an empty name is said beside the field.
  const ready = !busy;

  const create = () => {
    const { errors: found, request } = newBotRequest(
      { name, instructions, finish },
      bots,
    );
    setErrors(found);
    if (request) onCreate(request);
  };

  return (
    <View className="gap-5">
      <Notice message={failure} />
      <View className="gap-3.5">
        <View className="flex-row gap-[13px]">
          <View style={{ marginTop: 5 }}>
            <FinishPickerTrigger
              seed={NEW_SEED}
              finish={finish}
              name={name.trim() || "New Bot"}
              size={56}
              expanded={open}
              onToggle={() => setOpen((was) => !was)}
            />
          </View>
          <TextField
            isInvalid={Boolean(errors.name)}
            className="min-w-0 flex-1"
          >
            <Label>Name</Label>
            <Input
              placeholder="Name your Bot"
              value={name}
              autoFocus={autoFocus}
              autoCapitalize="words"
              onChangeText={(next) => {
                setName(next);
                if (errors.name) setErrors((was) => ({ ...was, name: "" }));
              }}
            />
            {errors.name ? <FieldError>{errors.name}</FieldError> : null}
          </TextField>
        </View>
        {open ? (
          <FinishPicker
            value={finish}
            onChoose={(next) => {
              // A new colour shows on the orb with the palette still open; the chosen one again closes it.
              if (next === finish) setOpen(false);
              else setChosen(next);
            }}
          />
        ) : null}
      </View>
      <TextField isInvalid={Boolean(errors.instructions)}>
        <View className="flex-row items-center justify-between gap-2.5">
          <Label>Instructions</Label>
          <Text className="text-[12px] text-muted">Optional</Text>
        </View>
        <TextArea
          placeholder="What should this Bot do?"
          value={instructions}
          onChangeText={setInstructions}
          style={{ minHeight: 103 }}
        />
        {errors.instructions ? (
          <FieldError>{errors.instructions}</FieldError>
        ) : null}
      </TextField>
      <View className="flex-row justify-end">
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !ready, busy }}
          disabled={!ready}
          onPress={create}
          className="items-center justify-center rounded-[3px] px-[18px] active:opacity-90"
          style={{
            minHeight: 44,
            backgroundColor: paint.textFill,
            borderColor: paint.stroke,
            borderWidth: 1,
            opacity: ready ? 1 : 0.5,
          }}
        >
          <Text
            weight={555}
            className="text-[14px] leading-[20px]"
            style={{ color: paint.arrow }}
          >
            Create Bot
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
