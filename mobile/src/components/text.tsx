import { Text as NativeText, type TextProps } from "react-native";
import { tv, type VariantProps } from "tailwind-variants";
import type { RedesignWeight } from "../redesign-weights";
import { cn } from "./cn";
import { weightStyle } from "./weight";

/**
 * Text in Inter, from the type scale. Every word on a screen is one of these: React Native passes
 * no font down from a parent, so a bare `Text` would draw in the system face.
 *
 * - `title`: a screen's own heading ("Your conversations").
 * - `heading`: a section, or a name at the top of a page.
 * - `body`: what a person reads: messages, rows.
 * - `label`: a control's or a row's name.
 * - `caption`: a time, a count, a Bot's name over a line.
 */
const text = tv({
  base: "font-normal text-foreground",
  variants: {
    variant: {
      title: "font-semibold text-2xl",
      heading: "font-semibold text-lg",
      body: "text-base leading-6",
      label: "font-medium text-base",
      caption: "text-xs",
    },
    tone: {
      default: "",
      muted: "text-muted",
      danger: "text-danger",
      success: "text-success",
      warning: "text-warning",
    },
  },
  defaultVariants: { variant: "body", tone: "default" },
});

export type TextVariant = VariantProps<typeof text>;

export function Text({
  variant,
  tone,
  weight,
  className,
  style,
  ...props
}: TextProps &
  TextVariant & {
    className?: string;
    /**
     * One of the new design's weights (`560` for a Bot's name), drawn exactly from Inter's variable
     * face (./weight.ts). Only for the new design's components; today's keep the variant's face.
     */
    weight?: RedesignWeight;
  }) {
  return (
    <NativeText
      accessibilityRole={
        variant === "title" || variant === "heading" ? "header" : undefined
      }
      {...props}
      style={weight === undefined ? style : [weightStyle(weight), style]}
      className={cn(text({ variant, tone }), className)}
    />
  );
}
