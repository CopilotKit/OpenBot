import { Alert, Pressable, View } from "react-native";
import { IconShieldCheck, IconShieldExclamation } from "../icons";
import {
  SKIP_APPROVALS_MEANS,
  SKIP_APPROVALS_STILL_ASKS,
  SKIP_APPROVALS_TITLE,
} from "../shared-copy/approval-settings-words";
import type { SkipApprovals } from "../skip-approvals";
import { cn } from "./cn";
import { Icon } from "./icon";
import { statusFill } from "./status-tint";
import { Text } from "./text";

/**
 * Skip approvals in the message box: a shield, which says plainly what it does before it turns it on. Turning it off
 * asks nothing, since that only makes Bots ask again.
 */
export function SkipApprovalsButton({
  skip,
  disabled,
}: {
  skip: SkipApprovals;
  disabled?: boolean;
}) {
  const off = disabled || skip.saving;
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={SKIP_APPROVALS_TITLE}
      accessibilityState={{ checked: skip.on, disabled: off }}
      disabled={off}
      hitSlop={8}
      onPress={() => {
        if (skip.on) {
          skip.change(false);
          return;
        }
        Alert.alert(
          "Skip approvals in this conversation?",
          `${SKIP_APPROVALS_MEANS} ${SKIP_APPROVALS_STILL_ASKS}`,
          [
            { text: "Cancel", style: "cancel" },
            { text: SKIP_APPROVALS_TITLE, onPress: () => skip.change(true) },
          ],
        );
      }}
      className={cn(
        "size-8 items-center justify-center rounded-full active:bg-fill",
        off && "opacity-40",
      )}
    >
      <Icon
        icon={skip.on ? IconShieldExclamation : IconShieldCheck}
        size={18}
        color={skip.on ? "accent-warning" : "accent-foreground"}
      />
    </Pressable>
  );
}

/** The line over the message box while approvals are skipped: always there, with one press to turn it off here. */
export function SkipApprovalsLine({ skip }: { skip: SkipApprovals }) {
  if (!skip.on) return null;
  return (
    <View
      className={cn(
        "flex-row items-center gap-2.5 rounded-lg border border-warning/30 py-1 pr-1 pl-3",
        statusFill.warning,
      )}
    >
      <Icon icon={IconShieldExclamation} size={16} color="accent-warning" />
      <Text className="min-w-0 flex-1 text-sm leading-5">
        <Text className="font-medium text-sm">Skip approvals is on</Text>
        {skip.forBot ? " for this Bot." : "."} Bots act without asking you.
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Turn off Skip approvals"
        accessibilityState={{ disabled: skip.saving }}
        disabled={skip.saving}
        hitSlop={6}
        onPress={() => skip.change(false)}
        className={cn(
          "h-9 shrink-0 items-center justify-center rounded-lg px-2.5 active:bg-fill",
          skip.saving && "opacity-40",
        )}
      >
        <Text className="font-medium text-sm">Turn off</Text>
      </Pressable>
    </View>
  );
}
