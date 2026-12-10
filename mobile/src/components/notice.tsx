import type { ReactNode } from "react";
import { View } from "react-native";
import { IconAlertCircle, IconAlertTriangle, IconInfoCircle } from "../icons";
import { useShareDetails } from "../share-details";
import { cn } from "./cn";
import { Icon } from "./icon";
import { statusFill } from "./status-tint";
import { Text } from "./text";

/**
 * A line that says something went wrong, or needs the person, and what to do next. `danger` is
 * for what failed; `warning` for what waits on them; `info` says no color at all.
 *
 * What failed offers "Share details" under it (../share-details.ts): the error, the screen and the app, for a bug
 * report. `details={false}` leaves it off, for a failure the person fixes themselves.
 */
export function Notice({
  tone = "danger",
  message,
  action,
  details = true,
}: {
  tone?: "danger" | "warning" | "info";
  message?: string;
  action?: ReactNode;
  details?: boolean;
}) {
  const share = useShareDetails();
  if (!message) return null;
  return (
    <View
      accessibilityRole="alert"
      className={cn(
        "flex-row items-start gap-2.5 rounded-lg border px-3 py-2.5",
        // 20% in dark, as the web app's alert: at 10% over the dark grays a red comes out gray.
        tone === "danger" && `border-danger/30 ${statusFill.danger}`,
        tone === "warning" && `border-warning/30 ${statusFill.warning}`,
        tone === "info" && "border-border bg-surface",
      )}
    >
      <View className="pt-0.5">
        <Icon
          icon={
            tone === "danger"
              ? IconAlertCircle
              : tone === "warning"
                ? IconAlertTriangle
                : IconInfoCircle
          }
          size={16}
          color={
            tone === "danger"
              ? "accent-danger"
              : tone === "warning"
                ? "accent-warning"
                : "accent-muted"
          }
        />
      </View>
      <View className="flex-1 gap-2">
        <Text className="text-sm leading-5">{message}</Text>
        {action}
        {tone === "danger" && details ? (
          <Text
            accessibilityRole="button"
            onPress={() => share(message)}
            className="self-start font-medium text-foreground text-sm underline"
          >
            Share details
          </Text>
        ) : null}
      </View>
    </View>
  );
}
