import { type ComponentProps, useState } from "react";
import { type FlatListProps, type LayoutChangeEvent, View } from "react-native";
import { emptyRowMargin, TRANSCRIPT_GAP } from "../transcript-rows";

/** What a conversation's list holds its lines in: the gap between them, from the one rule. */
export const TRANSCRIPT_CONTENT = { gap: TRANSCRIPT_GAP } as const;

/** What the list hands the cell it draws each line in. */
type CellProps = ComponentProps<
  NonNullable<FlatListProps<unknown>["CellRendererComponent"]>
>;

/**
 * Each line of a conversation's list, in the cell the list would draw (its style, the inverted list's
 * flip included, and the layout the list reads), measured: a line that drew nothing gives back its gap
 * (../transcript-rows.ts). Every conversation list on the phone draws its lines in this cell.
 */
export function TranscriptCell({
  children,
  style,
  onLayout,
  onFocusCapture,
}: CellProps) {
  const [height, setHeight] = useState<number | undefined>(undefined);
  const margin = emptyRowMargin(height);
  return (
    <View
      style={margin === 0 ? style : [style, { marginTop: margin }]}
      onFocusCapture={onFocusCapture}
      onLayout={(event: LayoutChangeEvent) => {
        onLayout?.(event);
        setHeight(event.nativeEvent.layout.height);
      }}
    >
      {children}
    </View>
  );
}
