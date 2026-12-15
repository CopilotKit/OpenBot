import { ActivityIndicator, Pressable, View } from "react-native";
import { useCSSVariable } from "uniwind";
import {
  IconCheck,
  IconClock,
  IconPlug,
  IconPlus,
  type TablerIcon,
} from "../icons";
import { cn } from "./cn";
import { Icon } from "./icon";

/**
 * Where an app stands for the person, as the round icon at the end of its row in Browse apps and Connections:
 *
 * - `add`: nobody has added it; a press adds and connects it (or asks an admin for it: `label` says which).
 * - `connect`: it is added, and the person's account isn't connected yet; a press goes on to connect it.
 * - `connected`: it is set up, with the person's account connected.
 * - `requested`: they asked an admin for it, and wait.
 * - `busy`: a press is under way.
 */
export type AppState = "add" | "connect" | "connected" | "requested" | "busy";

const GLYPH: Record<Exclude<AppState, "busy">, TablerIcon> = {
  add: IconPlus,
  connect: IconPlug,
  connected: IconCheck,
  requested: IconClock,
};

export function AppStateIcon({
  state,
  label,
  onPress,
  disabled,
}: {
  state: AppState;
  /** What a screen reader says: the press ("Connect 21risk"), or where it stands ("21risk is connected"). */
  label: string;
  /** For `add` and `connect`, which a press moves on. */
  onPress?: () => void;
  disabled?: boolean;
}) {
  const muted = useCSSVariable("--color-muted") as string | undefined;
  if (state === "busy")
    return (
      <View className="size-9 items-center justify-center">
        <ActivityIndicator color={muted} />
      </View>
    );
  const pressable = (state === "add" || state === "connect") && onPress;
  const glyph = (
    <Icon
      icon={GLYPH[state]}
      size={18}
      strokeWidth={2}
      color={
        state === "connected"
          ? "accent-success"
          : state === "requested"
            ? "accent-muted"
            : "accent-foreground"
      }
    />
  );
  if (!pressable)
    return (
      <View
        accessible
        accessibilityLabel={label}
        className="size-9 items-center justify-center"
      >
        {glyph}
      </View>
    );
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: Boolean(disabled) }}
      disabled={disabled}
      hitSlop={6}
      onPress={onPress}
      className={cn(
        "size-9 items-center justify-center rounded-full bg-fill active:opacity-60",
        disabled && "opacity-40",
      )}
    >
      {glyph}
    </Pressable>
  );
}
