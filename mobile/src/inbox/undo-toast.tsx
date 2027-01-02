import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Pressable, View } from "react-native";
import { Icon, Text } from "../components";
import { IconX } from "../icons";
import { DISMISSED, UNDO_MS } from "./inbox-model";

/**
 * "Dismissed from review", with Undo and a close, low in thumb reach, after a row is dismissed. It goes after 6.5
 * seconds (the design's, over Base UI's 5), and the count starts again while a finger is on it, so reaching for Undo
 * never loses it. Said to a screen reader as it appears. A dismissal stays reachable after it goes: Done, then
 * Dismissed, brings it back.
 */
export function UndoToast({
  onUndo,
  onClose,
  message = DISMISSED,
}: {
  onUndo: () => void;
  onClose: () => void;
  message?: string;
}) {
  const close = useRef(onClose);
  close.current = onClose;
  // One clock per toast: a new dismissal mounts a new toast.
  const [clock] = useState(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const hold = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    return {
      hold,
      start: () => {
        hold();
        timer = setTimeout(() => close.current(), UNDO_MS);
      },
    };
  });
  const { start, hold } = clock;
  const said = useRef(message);
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(
      `${said.current}. Undo is available.`,
    );
    clock.start();
    return clock.hold;
  }, [clock]);
  return (
    <View
      pointerEvents="box-none"
      className="absolute right-0 bottom-0 left-0 items-center px-4 pb-6"
    >
      <View
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        onTouchStart={hold}
        onTouchEnd={start}
        onTouchCancel={start}
        className="flex-row items-center gap-1 rounded-md border border-border bg-surface py-1 pr-[5px] pl-3.5"
      >
        <Text className="text-[13px] leading-[18px]">{message}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Undo"
          onPress={onUndo}
          className="min-h-11 justify-center rounded-md px-2.5 active:bg-fill"
        >
          <Text className="font-semibold text-[13px] leading-[18px]">Undo</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          onPress={onClose}
          className="size-11 items-center justify-center rounded-md active:bg-fill"
        >
          <Icon icon={IconX} size={16} color="accent-muted" />
        </Pressable>
      </View>
    </View>
  );
}
