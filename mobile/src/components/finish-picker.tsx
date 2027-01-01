import { useState } from "react";
import { Pressable, useColorScheme, View } from "react-native";
import { finishPaint } from "../bot-finish";
import type { FinishName } from "../finishes";
import { IconChevronDown } from "../icons";
import { finishPickerLabel, PICKER_FINISHES } from "../new-bot-form";
import { botFinish } from "../orb-palette";
import { BotOrb } from "./bot-orb";
import { Text } from "./text";

/*
 * THE FINISH PICKER: the new design's one compact palette, in New Bot and in Bot settings, as the web app's
 * (app/src/components/bots/finish-picker.tsx) and at its measured values: 44-point swatches, eight to a row (four
 * where the palette is narrower than 352 points), each a 28-point orb in its finish; the chosen one ringed 1.5 points
 * in its colour, 3 points in; the name of the one chosen, or held, written under them.
 *
 * Every swatch is named for its finish ("Ruby", "Coral", …) in a group named "Orb color". On the web they are toggle
 * buttons; here they are the phone's one-of-many choice (a radio group, as ChoiceList), which VoiceOver and TalkBack
 * read as "selected, 3 of 16". Choosing changes nothing by itself: the host saves it (updateBot's `finish`) or keeps
 * it for the new Bot (createBot's).
 */

const SWATCH = 44;
const SWATCH_ORB = 28;
/** The ring sits 3 points inside the swatch. */
const RING_INSET = 3;

/** The swatch's own seed: a chosen finish is drawn the same whatever the seed. */
const swatchSeed = (name: FinishName) => `finish:${name}`;

/**
 * The orb that opens the palette: the Bot's orb in the finish it has (or will have), with a small chevron disc,
 * 56 points in New Bot, 36 in the web app's Bot settings (inside a 44-point target), and the size of the orb at the
 * top of the phone's Bot page.
 */
export function FinishPickerTrigger({
  seed,
  finish,
  name,
  size,
  expanded,
  onToggle,
}: {
  /** The Bot's avatarSeed (a new Bot: any stable seed). */
  seed: string;
  /** The finish chosen or saved; null when the Bot has none saved. */
  finish: string | null;
  /** The Bot's name, for the orb. */
  name: string;
  size: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const scheme = useColorScheme();
  const drawn = botFinish(seed, finish).finish;
  const paint = finishPaint(drawn, scheme);
  const small = size < SWATCH;
  const disc = small ? 16 : 18;
  const box = small ? SWATCH : size;
  // A small orb keeps a 44-point target without taking more room.
  const pad = (box - size) / 2;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={finishPickerLabel(drawn)}
      accessibilityState={{ expanded }}
      onPress={onToggle}
      hitSlop={small ? 0 : 4}
      style={{
        width: box,
        height: box,
        margin: -pad,
        padding: pad,
      }}
      className="active:opacity-90"
    >
      <BotOrb seed={seed} finish={finish} name={name} size={size} />
      <View
        pointerEvents="none"
        className="items-center justify-center rounded-full border border-border bg-background"
        style={{
          position: "absolute",
          right: small ? 0 : -2,
          bottom: small ? 0 : -1,
          width: disc,
          height: disc,
          shadowColor: "#000",
          shadowOpacity: 0.07,
          shadowRadius: 2,
          shadowOffset: { width: 0, height: 1 },
        }}
      >
        <View
          style={expanded ? { transform: [{ rotate: "180deg" }] } : undefined}
        >
          <IconChevronDown
            size={11}
            strokeWidth={2}
            color={expanded ? paint.badge : undefined}
            className={expanded ? undefined : "text-muted"}
          />
        </View>
      </View>
    </Pressable>
  );
}

/**
 * The palette itself, shown only while open: the host draws it under its trigger and removes it to close. Pressing
 * the chosen swatch again is passed too; the host decides (New Bot and Bot settings close the palette).
 */
export function FinishPicker({
  value,
  onChoose,
}: {
  /** The finish chosen now (drawn from the seed when none was saved). */
  value: FinishName;
  onChoose: (name: FinishName) => void;
}) {
  const scheme = useColorScheme();
  const [width, setWidth] = useState(0);
  // The finish named under the swatches: held, else chosen.
  const [held, setHeld] = useState<FinishName | null>(null);
  const label =
    PICKER_FINISHES.find((finish) => finish.name === (held ?? value))?.label ??
    "";
  const perRow = width > 0 && width < 352 ? 4 : 8;
  const cell = Math.min(
    perRow === 4 ? 54 : 50,
    Math.max(SWATCH, width / perRow),
  );
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel="Orb color"
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={{ gap: 2, alignItems: "center" }}
    >
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          justifyContent: "center",
          width: width > 0 ? cell * perRow : undefined,
        }}
      >
        {PICKER_FINISHES.map((finish) => {
          const chosen = finish.name === value;
          const ring = finishPaint(finish, scheme).badge;
          return (
            <View
              key={finish.name}
              style={{ width: cell, alignItems: "center" }}
            >
              <Pressable
                accessibilityRole="radio"
                accessibilityLabel={finish.label}
                accessibilityState={{ checked: chosen }}
                onPress={() => onChoose(finish.name)}
                onPressIn={() => setHeld(finish.name)}
                onPressOut={() => setHeld(null)}
                style={{
                  width: SWATCH,
                  height: SWATCH,
                  alignItems: "center",
                  justifyContent: "center",
                  borderRadius: SWATCH / 2,
                }}
              >
                {({ pressed }) => (
                  <>
                    <View
                      style={{
                        transform: [{ scale: pressed ? 0.94 : 1 }],
                      }}
                    >
                      <BotOrb
                        seed={swatchSeed(finish.name)}
                        finish={finish.name}
                        name={finish.label}
                        size={SWATCH_ORB}
                      />
                    </View>
                    {chosen ? (
                      <View
                        pointerEvents="none"
                        style={{
                          position: "absolute",
                          top: RING_INSET,
                          left: RING_INSET,
                          right: RING_INSET,
                          bottom: RING_INSET,
                          borderRadius: SWATCH / 2,
                          borderWidth: 1.5,
                          borderColor: ring,
                        }}
                      />
                    ) : null}
                  </>
                )}
              </Pressable>
            </View>
          );
        })}
      </View>
      <Text
        importantForAccessibility="no"
        accessibilityElementsHidden
        weight={490}
        className="text-center text-[12px] text-muted leading-[18px] tracking-[-0.12px]"
        style={{ minHeight: 18 }}
      >
        {label}
      </Text>
    </View>
  );
}
