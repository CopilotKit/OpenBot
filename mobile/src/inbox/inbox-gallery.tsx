import { useState } from "react";
import { View } from "react-native";
import { Notice, Text } from "../components";
import { ListedCard } from "../task-cards";
import { type InboxEntry, type InboxTab, TARGET_GONE } from "./inbox-model";
import { InboxRow } from "./inbox-row";
import { Tabs } from "./inbox-screen";
import { UndoToast } from "./undo-toast";

const DAY = { date: "2026-12-31", timeZone: "America/New_York" };

const sample = (over: Partial<InboxEntry> & { id: string }): InboxEntry => ({
  kind: "item",
  sourceId: over.id,
  state: "needs_you",
  speed: "today",
  rank: 1,
  title:
    "Acme's renewal is due Friday, and the discount they asked for needs your yes",
  detail: "They asked for 12% on a two-year term. Last year's was 8%.",
  ask: "",
  bots: [{ id: "b_sales", name: "Sales", avatarSeed: "sales", role: "holder" }],
  taskId: null,
  conversationId: "c_sales",
  raisedAt: "2026-12-31T15:51:00.000Z",
  updatedAt: "2026-12-31T15:51:00.000Z",
  doneAt: null,
  ...over,
});

/**
 * Inbox's parts in the dev gallery (app/gallery.tsx), in the states the design draws: the tabs with For review's
 * count, a row to review, one to answer, one a link opened (in its Bot's finish), one opened on its card, one done,
 * a link to a row that is gone, and the Undo toast after a dismissal. Swipe a row to see its two actions.
 */
export function InboxGallery() {
  const [tab, setTab] = useState<InboxTab>("review");
  const [open, setOpen] = useState(true);
  const [toast, setToast] = useState(true);
  const opened = sample({
    id: "i_open",
    title: "Move Thursday's design review",
  });
  return (
    <View className="gap-2">
      <Tabs tab={tab} onChange={setTab} reviewCount={128} />
      <InboxRow
        entry={sample({ id: "i_review" })}
        day={DAY}
        expanded={false}
        onToggle={() => {}}
        onDismiss={() => setToast(true)}
      />
      <InboxRow
        entry={sample({
          id: "q_answer",
          kind: "question",
          title: "Which of the two venues should I hold for the offsite?",
          bots: [
            { id: "b_ops", name: "Ops", avatarSeed: "ops", role: "holder" },
          ],
          raisedAt: "2026-12-30T21:10:00.000Z",
        })}
        day={DAY}
        expanded={false}
        onToggle={() => {}}
      />
      <InboxRow
        entry={sample({
          id: "ap_now",
          kind: "approval",
          speed: "now",
          title: "Research wants to send the board deck to Dana",
          bots: [
            {
              id: "b_research",
              name: "Research",
              avatarSeed: "research",
              finish: "gold",
              role: "holder",
            },
          ],
        })}
        day={DAY}
        expanded={false}
        focused
        onToggle={() => {}}
      />
      <InboxRow
        entry={opened}
        day={DAY}
        expanded={open}
        onToggle={() => setOpen((was) => !was)}
        review={<ListedCard said={opened} showTitle={false} />}
      />
      <InboxRow
        entry={sample({
          id: "t_done",
          kind: "task",
          state: "done",
          title: "Q4 pipeline summary sent to the team",
          doneAt: "2026-12-31T14:02:00.000Z",
        })}
        day={DAY}
        expanded={false}
        onToggle={() => {}}
      />
      <Notice message={TARGET_GONE} />
      <View className="h-28">
        {toast ? (
          <UndoToast
            onUndo={() => setToast(false)}
            onClose={() => setToast(false)}
          />
        ) : (
          <Text tone="muted" className="text-[13px]">
            Swipe the first row left to dismiss it.
          </Text>
        )}
      </View>
    </View>
  );
}
