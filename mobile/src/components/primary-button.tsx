import { Button } from "heroui-native/button";
import type { ReactNode } from "react";
import { cn } from "./cn";

/**
 * The one wide button a screen goes on with: round, at the platforms' large size, and disabled in their own quiet
 * fill and quiet label, not the button faded to grey. `leading` sits before the label (a tick once a step is done).
 */
export function PrimaryButton({
  children,
  onPress,
  disabled = false,
  className,
  labelClassName,
  leading,
}: {
  children: string;
  onPress?: () => void;
  disabled?: boolean;
  className?: string;
  labelClassName?: string;
  leading?: ReactNode;
}) {
  return (
    <Button
      size="lg"
      className={cn(
        "rounded-full",
        disabled && "bg-foreground/10 disabled:opacity-100",
        className,
      )}
      isDisabled={disabled}
      onPress={onPress}
    >
      {leading}
      <Button.Label
        className={cn(disabled && "text-foreground/40", labelClassName)}
      >
        {children}
      </Button.Label>
    </Button>
  );
}
