import { useState } from "react";
import { View } from "react-native";
import { Notice, Text } from "../components";
import { ListedCard } from "../task-cards";
import {
  GALLERY_DAY,
  GALLERY_ENTRIES,
  GALLERY_LINKED,
  GALLERY_OPENED,
} from "./gallery-samples";
import { type InboxTab, TARGET_GONE, tabLines, tabTotal } from "./inbox-model";
import { InboxRow } from "./inbox-row";
import { Subhead, Tabs } from "./inbox-screen";
import { UndoToast } from "./undo-toast";

/**
 * Inbox's parts in the dev gallery (app/gallery.tsx), drawn through the screen's own lines (`tabLines`) and parts, in
 * the states the design draws: the tabs across the width with For review's count; For review as the design captures
 * it, Now (with its dot) then Today, then Later; a row to answer, one a link opened (in its Bot's finish), one opened
 * on its card; Done today; a link to a row that is gone; and the Undo toast after a dismissal. Swipe a row to see its
 * two actions.
 */
export function InboxGallery() {
  const [tab, setTab] = useState<InboxTab>("review");
  const [open, setOpen] = useState<ReadonlySet<string>>(
    new Set([GALLERY_OPENED]),
  );
  const [toast, setToast] = useState(true);
  const lines = tabLines(GALLERY_ENTRIES, tab, { loaded: true });
  // One plain row drawn swiped open to Dismiss, to show the design's sweep colour behind it.
  const swiped = lines.find(
    (line) =>
      "entry" in line &&
      line.entry.id !== GALLERY_LINKED &&
      line.entry.id !== GALLERY_OPENED,
  );
  const swipedId = swiped && "entry" in swiped ? swiped.entry.id : null;
  const reviewCount = tabTotal("review", {
    needsYou: 128,
    later: 1,
    beingHandled: 0,
    done: 1,
    now: 1,
  });
  return (
    <View className="-mx-4 gap-0.5">
      <Tabs tab={tab} onChange={setTab} reviewCount={reviewCount} />
      {lines.map((line) => {
        if (line.kind === "subhead")
          return <Subhead key={line.key} text={line.text} now={line.now} />;
        if (line.kind === "empty")
          return (
            <Text key={line.key} tone="muted" className="px-4 py-3 text-[13px]">
              {line.text}
            </Text>
          );
        const one = line.entry;
        const expanded = open.has(one.id);
        return (
          <View key={line.key} className="px-1.5">
            <InboxRow
              entry={one}
              day={GALLERY_DAY}
              expanded={expanded}
              focused={one.id === GALLERY_LINKED}
              {...(one.id === swipedId
                ? { restsOpen: "dismiss" as const }
                : {})}
              onToggle={() =>
                setOpen((was) => {
                  const next = new Set(was);
                  if (next.has(one.id)) next.delete(one.id);
                  else next.add(one.id);
                  return next;
                })
              }
              onDismiss={() => setToast(true)}
              review={<ListedCard said={one} showTitle={false} />}
            />
          </View>
        );
      })}
      <View className="px-4 pt-2">
        <Notice message={TARGET_GONE} />
      </View>
      <View className="h-28">
        {toast ? (
          <UndoToast
            onUndo={() => setToast(false)}
            onClose={() => setToast(false)}
          />
        ) : (
          <Text tone="muted" className="px-4 text-[13px]">
            Swipe a row left to dismiss it.
          </Text>
        )}
      </View>
    </View>
  );
}
