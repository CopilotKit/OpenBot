import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { useUniwind } from "uniwind";
import type { TaskListDay } from "../api/generated/model";
import { finishOf, finishPaint } from "../bot-finish";
import { BotOrb, cn, Icon, Text } from "../components";
import {
  IconCircleCheck,
  IconDeviceDesktop,
  IconEyeOff,
  IconInbox,
  IconMessage,
  IconShieldCheck,
  IconStack2,
  type TablerIcon,
} from "../icons";
import { type KindMark, kindMark, rowLead } from "../shared-copy/coordinator";
import { holderOf, type InboxEntry, reviewVerb, rowMeta } from "./inbox-model";
import { SweepRow } from "./sweep-row";

/** Each kind's glyph (`kindMark`, shared with the web's rows). */
const KIND_GLYPHS: Record<KindMark, TablerIcon> = {
  done: IconCircleCheck,
  approval: IconShieldCheck,
  question: IconMessage,
  computer: IconDeviceDesktop,
  finding: IconInbox,
};

/** The glyph on a row's review button: what kind of thing it is. */
export function kindIcon(
  entry: Pick<InboxEntry, "kind" | "state" | "looksDone">,
): TablerIcon {
  return KIND_GLYPHS[kindMark(entry)];
}

/**
 * What leads a row, by the rule the web's rows read too (`rowLead`): its Bot's orb; or, with no Bot of the person's
 * behind it, a mark on the rows' icon tile at the orb's size: the checks across Bots' stacked layers (the design's
 * glyph for Every Bot), or the glyph of what it is. Never an empty slot, and never a neutral orb standing in.
 */
export function RowLead({ entry }: { entry: InboxEntry }) {
  const holder = holderOf(entry);
  const lead = rowLead(entry, holder, entry.checks === true);
  if (lead.lead === "orb" && holder)
    return (
      <BotOrb
        seed={holder.avatarSeed || null}
        finish={holder.finish}
        name={holder.name}
        size={22}
      />
    );
  return (
    <View
      testID={`inbox-row-lead-${lead.lead}`}
      className="size-[22px] items-center justify-center rounded-md border border-border bg-background"
    >
      <Icon
        icon={lead.lead === "kind" ? KIND_GLYPHS[lead.mark] : IconStack2}
        size={14}
        color="accent-muted"
      />
    </View>
  );
}

/**
 * One Inbox row, as the design draws it on a phone (390 wide): the holding Bot's orb (22, the design's phone size),
 * the title (15, two lines at most, starting 50 in) over "Bot · 10:51 AM", and on the right the review button (86 by 44: the kind's glyph and Review or Answer).
 * Review opens the row in place, never starting anything; what it holds is `review`. Right swipe does the same, left
 * dismisses with Undo (./sweep-row.tsx), where `onDismiss` is given.
 *
 * The row a link opened is marked in its Bot's finish (its `selected` fill and `accent` edge, ../bot-finish.ts): the one
 * colour a phone screen sets by style, because it is the Bot's.
 */
export function InboxRow({
  entry,
  day,
  expanded,
  focused = false,
  onToggle,
  onDismiss,
  review,
  restsOpen,
}: {
  /** Drawn already swiped open on this side (the gallery's swiped row). */
  restsOpen?: "review" | "dismiss";
  entry: InboxEntry;
  day: Pick<TaskListDay, "date" | "timeZone"> | null | undefined;
  expanded: boolean;
  focused?: boolean;
  onToggle: () => void;
  onDismiss?: () => void;
  review?: ReactNode;
}) {
  const { theme } = useUniwind();
  const holder = holderOf(entry);
  // No record of the Bot: the neutral orb, never a colour worked out from its id.
  const seed = holder?.avatarSeed || null;
  const paint = focused
    ? finishPaint(
        finishOf({
          id: holder?.id ?? entry.sourceId,
          avatarSeed: seed,
          finish: holder?.finish,
        })?.finish,
        theme === "dark" ? "dark" : "light",
      )
    : null;
  const verb = reviewVerb(entry);
  const meta = rowMeta(entry, day);
  return (
    <View
      className={cn("rounded-md", expanded && "bg-fill/25")}
      style={
        paint
          ? {
              backgroundColor: paint.selected,
              borderLeftWidth: 2,
              borderLeftColor: paint.accent,
            }
          : undefined
      }
    >
      <SweepRow
        {...(restsOpen ? { restsOpen } : {})}
        review={{
          label: verb,
          description: `${verb}: ${entry.title}`,
          icon: kindIcon(entry),
          onPress: () => {
            if (!expanded) onToggle();
          },
        }}
        {...(onDismiss
          ? {
              dismiss: {
                label: "Dismiss",
                description: `Dismiss: ${entry.title}`,
                icon: IconEyeOff,
                onPress: onDismiss,
              },
            }
          : {})}
      >
        <View className="min-h-[66px] flex-row items-center gap-2.5 py-2 pr-1.5 pl-3">
          <RowLead entry={entry} />
          <View className="flex-1 gap-0.5">
            <Text
              numberOfLines={2}
              className="font-medium text-[15px] leading-[22px] tracking-[-0.2px]"
            >
              {entry.title}
            </Text>
            {meta ? (
              <Text
                tone="muted"
                numberOfLines={1}
                className="text-[13px] leading-[18px]"
              >
                {meta}
              </Text>
            ) : null}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${verb}: ${entry.title}`}
            accessibilityState={{ expanded }}
            onPress={onToggle}
            style={{ width: 86 }}
            className="min-h-11 flex-row items-center justify-center gap-[5px] rounded-md px-2 active:bg-fill"
          >
            <Icon
              icon={kindIcon(entry)}
              size={16}
              color={expanded ? "accent-foreground" : "accent-muted"}
            />
            <Text
              className={cn(
                "font-medium text-[13px] leading-[19.5px]",
                expanded ? "text-foreground" : "text-muted",
              )}
            >
              {verb}
            </Text>
          </Pressable>
        </View>
      </SweepRow>
      {expanded && review ? (
        <View className="gap-1.5 px-3 pt-1 pb-4">{review}</View>
      ) : null}
    </View>
  );
}
