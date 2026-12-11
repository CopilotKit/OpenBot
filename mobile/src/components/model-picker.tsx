import { Popover } from "heroui-native/popover";
import { Slider } from "heroui-native/slider";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Keyboard,
  Pressable,
  ScrollView,
  useWindowDimensions,
  View,
} from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import type { ModelChoiceInput } from "../api/generated/model";
import type { ChatModelOption } from "../chat-model";
import {
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
} from "../icons";
import { cn } from "./cn";
import { Icon } from "./icon";
import { Text } from "./text";

export type ComposerModels = {
  modelLabel: string;
  effortLabel?: string;
  modelOptions: ChatModelOption[];
  thinking: ChatModelOption[];
  disabled?: boolean;
  saving?: boolean;
  error?: string;
  /** The chat's choice couldn't be read, so nothing can be picked yet: said inside the picker. */
  readError?: string;
  /** The picker opened: a chance to clear an old notice, or read a failed choice again. */
  onOpen?: () => void;
  onPick: (input: ModelChoiceInput) => void;
};

/** Model and thinking at a glance. The model name opens the full list inside the same panel. */
export function ModelPicker({ models }: { models: ComposerModels }) {
  const [open, setOpen] = useState(false);
  const [allModels, setAllModels] = useState(false);
  const [moving, setMoving] = useState<number | null>(null);
  const { width, height } = useWindowDimensions();
  const { modelLabel, effortLabel, thinking, disabled, saving, readError } =
    models;
  // Made anew with each render of the conversation: read when the picker opens, not a reason to make changeOpen again.
  const onOpen = useRef(models.onOpen);
  onOpen.current = models.onOpen;
  const selected = Math.max(
    0,
    thinking.findIndex((option) => option.chosen),
  );
  const stop = moving ?? selected;
  const shownEffort = thinking[stop]?.label ?? effortLabel;
  const showModels = allModels || thinking.length === 0;

  const changeOpen = useCallback((next: boolean) => {
    setOpen(next);
    if (next) onOpen.current?.();
    else {
      setAllModels(false);
      setMoving(null);
    }
  }, []);

  // A level let go of stays where it was let go until its save ends, saved or refused, so the thumb doesn't jump back.
  const wasSaving = useRef(saving);
  useEffect(() => {
    if (wasSaving.current && !saving) setMoving(null);
    wasSaving.current = saving;
  }, [saving]);

  useEffect(() => {
    if (!open) return;
    // Hiding the keyboard moves the composer without laying out the popover's anchor.
    const hide = Keyboard.addListener("keyboardDidHide", () =>
      changeOpen(false),
    );
    return () => hide.remove();
  }, [open, changeOpen]);

  function chooseEffort(index: number) {
    const option = thinking[index];
    if (disabled || !option || option.chosen) {
      setMoving(null);
      return;
    }
    setMoving(index);
    models.onPick(option.input);
  }

  return (
    <Popover isOpen={open} onOpenChange={changeOpen} className="min-w-0 shrink">
      <Popover.Trigger
        accessibilityLabel={`Model: ${modelLabel}${effortLabel ? `, thinking: ${effortLabel}` : ""}`}
        accessibilityState={{ expanded: open, busy: saving }}
        className="h-8 min-w-0 flex-row items-center gap-1 rounded-full px-1.5 active:bg-fill"
      >
        <Text numberOfLines={1} className="min-w-0 shrink font-medium text-sm">
          {modelLabel}
        </Text>
        {effortLabel ? (
          <Text tone="muted" numberOfLines={1} className="text-sm">
            {effortLabel}
          </Text>
        ) : null}
        <Icon icon={IconChevronDown} size={13} color="accent-muted" />
      </Popover.Trigger>
      <Popover.Portal unstable_accessibilityContainerViewIsModal>
        <Popover.Overlay accessible={false} className="bg-transparent" />
        <Popover.Content
          presentation="popover"
          placement="top"
          align="start"
          offset={8}
          width={Math.min(296, width - 32)}
          className="rounded-xl border border-border bg-overlay p-2 shadow-lg"
          background={null}
        >
          {readError ? (
            <Text tone="muted" className="px-2.5 pt-1 pb-2 text-sm">
              {readError}
            </Text>
          ) : null}
          {showModels ? (
            <>
              <View className="flex-row items-center gap-1 px-1">
                {thinking.length ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Back to thinking"
                    onPress={() => setAllModels(false)}
                    className="size-10 items-center justify-center rounded-lg active:bg-fill"
                  >
                    <Icon icon={IconChevronLeft} size={17} />
                  </Pressable>
                ) : null}
                <Text className="px-2 font-semibold text-sm">Models</Text>
              </View>
              <ScrollView
                keyboardShouldPersistTaps="handled"
                style={{ maxHeight: Math.min(328, height / 2) }}
              >
                {models.modelOptions.map((option) => (
                  <Pressable
                    key={`${option.input.connection ?? ""}/${option.value ?? ""}`}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: option.chosen, disabled }}
                    disabled={disabled}
                    onPress={() => {
                      if (!option.chosen) models.onPick(option.input);
                      changeOpen(false);
                    }}
                    className={cn(
                      "min-h-11 flex-row items-center gap-2 rounded-lg px-2.5 py-1 active:bg-fill",
                      option.chosen && "bg-fill",
                    )}
                  >
                    <Text className="flex-1 text-sm">{option.label}</Text>
                    {option.chosen ? <Icon icon={IconCheck} size={16} /> : null}
                  </Pressable>
                ))}
              </ScrollView>
            </>
          ) : (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Show all models"
                onPress={() => setAllModels(true)}
                className="min-h-11 flex-row items-center justify-center gap-1.5 rounded-lg px-2.5 active:bg-fill"
              >
                <Text
                  numberOfLines={1}
                  className="min-w-0 shrink font-semibold text-sm"
                >
                  {modelLabel}
                </Text>
                {shownEffort ? (
                  <Text tone="muted" className="text-sm">
                    {shownEffort}
                  </Text>
                ) : null}
                <Icon icon={IconChevronRight} size={15} color="accent-muted" />
              </Pressable>
              {thinking.length > 1 ? (
                // The floating panel can sit in a different native window from the composer.
                <GestureHandlerRootView unstable_forceActive>
                  <Slider
                    className="px-2 pt-1 pb-2"
                    minValue={0}
                    maxValue={thinking.length - 1}
                    step={1}
                    value={stop}
                    isDisabled={disabled}
                    onChange={(value) => setMoving(Number(value))}
                    onChangeEnd={(value) => chooseEffort(Number(value))}
                  >
                    <Slider.Track
                      collapsable={false}
                      className="h-11 rounded-full bg-fill"
                    >
                      <View
                        pointerEvents="none"
                        accessible={false}
                        className="absolute inset-y-0 right-3.5 left-3.5 flex-row items-center justify-between"
                      >
                        {thinking.map(({ label }) => (
                          <View
                            key={label}
                            className="size-1.5 rounded-full bg-muted/50"
                          />
                        ))}
                      </View>
                      <Slider.Thumb
                        accessibilityLabel="Thinking"
                        accessibilityValue={{
                          min: 0,
                          max: thinking.length - 1,
                          now: stop,
                          text: thinking[stop]?.label,
                        }}
                        accessibilityActions={[
                          { name: "increment" },
                          { name: "decrement" },
                        ]}
                        onAccessibilityAction={({ nativeEvent }) => {
                          if (nativeEvent.actionName === "increment")
                            chooseEffort(stop + 1);
                          if (nativeEvent.actionName === "decrement")
                            chooseEffort(stop - 1);
                        }}
                        classNames={{
                          thumbContainer: "size-8 rounded-full bg-accent",
                          thumbKnob: "rounded-full bg-background",
                        }}
                      />
                    </Slider.Track>
                  </Slider>
                </GestureHandlerRootView>
              ) : null}
            </>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover>
  );
}
