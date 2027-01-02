import { IconChevronRight } from "@/components/icons";
import { dismissSwipeAction, SwipeRow } from "@/components/redesign-phone";
import type { InboxRowFrame } from "./inbox-page";
import { usePhone } from "./use-phone";

/**
 * On a phone, each Inbox row in the phone's swipe row: a left swipe shows Dismiss from review (which
 * the Undo bar can take back), a right swipe the row's own Review, Answer or Open. A swipe only shows
 * an action or opens the row; an answer, an approval or any work still takes a tap inside it. A row
 * that can't be dismissed isn't wrapped, so it doesn't swipe at all. Off a phone, nothing is wrapped.
 */
export function useInboxSwipeFrame(): InboxRowFrame | undefined {
  const phone = usePhone();
  if (!phone) return undefined;
  return (row, actions) => {
    const { dismiss } = actions;
    if (!dismiss) return row;
    return (
      <SwipeRow
        enabled
        end={dismissSwipeAction({ title: actions.title, onDismiss: dismiss })}
        kind="review"
        rowKey={actions.key}
        start={{
          label: actions.label,
          description: `${actions.label} · ${actions.title}`,
          icon: <IconChevronRight aria-hidden />,
          onActivate: actions.review,
        }}
      >
        {row}
      </SwipeRow>
    );
  };
}
