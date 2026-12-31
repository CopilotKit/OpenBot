import { useState } from "react";
import { useColorScheme, View } from "react-native";
import { useSharedValue } from "react-native-reanimated";
import type { ConversationSummary } from "../api/generated/model";
import { botFinish, finishPaint } from "../bot-finish";
import { NoHits, SectionHeading, SortablePin, UndoToast } from "./parts";
import { type RowActions, SubthreadListRow } from "./row";
import { type DriverFilter, DRIVER_FILTER_EMPTY, listRow } from "./sections";

/** A subthread as listConversations sends it, for the gallery. */
function sample(
  id: string,
  extra: Partial<ConversationSummary> = {},
): ConversationSummary {
  return {
    id,
    name: "Growth Analyst",
    botIds: ["agent_growth"],
    threadId: `thread_${id}`,
    active: true,
    lastMessageAt: "2026-12-31T10:00:00.000Z",
    summary: null,
    opening: null,
    lastMessage: null,
    lastMessageBotId: null,
    createdAt: "2026-12-30T09:00:00.000Z",
    pinned: false,
    lastReadAt: null,
    canRename: true,
    task: false,
    work: [],
    ...extra,
  };
}

const noop: RowActions = {
  open: () => {},
  togglePin: () => {},
  options: () => {},
  archive: () => {},
  shift: () => {},
};

/**
 * The Subthreads tab's parts in the new design's states, for the dev gallery: sections and their fold, the driver
 * filter, a pinned row with its grip, rows waiting on the person, unread and working, an archived match, the empty
 * filter's line, and the undo toast. Swipe a row to the left to reveal Pin.
 */
export function SubthreadsGallery() {
  const scheme = useColorScheme();
  // A sample Bot with no Bot record behind it, so no saved finish.
  const paint = finishPaint(botFinish("growth", null).finish, scheme);
  const tint = { badge: paint.badge, selected: paint.selected };
  const [filter, setFilter] = useState<DriverFilter>("you");
  const [folded, setFolded] = useState(false);
  const [undo, setUndo] = useState(true);
  const lifted = useSharedValue(-1);
  const dy = useSharedValue(0);
  const heights = useSharedValue<number[]>([]);
  const drag = { lifted, dy, heights };
  const pins = [
    listRow(
      sample("p1", {
        summary: "Weekly funnel report",
        pinned: true,
        pinRank: "a0",
      }),
    ),
    listRow(
      sample("p2", {
        summary: "Renewal pricing for Acme",
        pinned: true,
        pinRank: "a1",
      }),
    ),
  ];
  const approval = listRow(
    sample("r1", { summary: "Send the Q4 deck to the board" }),
    {
      attention: "approval",
      later: false,
    },
  );
  const reply = listRow(
    sample("r2", { opening: "Which region should the test run in?" }),
    {
      attention: "input",
      later: false,
    },
  );
  const rest = [
    listRow(sample("s1", { summary: "Churn cohort analysis" })),
    listRow(sample("s2", { summary: "Draft the launch email", driver: "bot" })),
    listRow(
      sample("s3", {
        summary: "Old pipeline review",
        archivedAt: "2026-12-31T11:00:00.000Z",
      }),
    ),
  ];
  return (
    <View className="-mx-2 h-[720px]">
      <SectionHeading title="Pinned" folded={false} onToggle={() => {}} />
      {pins.map((row, index) => (
        <SortablePin key={row.id} index={index} drag={drag} onDrop={() => {}}>
          {(grip) => (
            <SubthreadListRow
              row={row}
              group="pinned"
              index={index}
              pins={pins.length}
              canMove
              unread={index === 0}
              working={false}
              selected={index === 1}
              botName="Growth Analyst"
              paint={tint}
              actions={noop}
              grip={grip}
            />
          )}
        </SortablePin>
      ))}
      <View className="mt-2.5">
        <SectionHeading
          title="For review"
          folded={folded}
          onToggle={() => setFolded((was) => !was)}
        />
      </View>
      {folded
        ? null
        : [approval, reply].map((row, index) => (
            <SubthreadListRow
              key={row.id}
              row={row}
              group="review"
              index={index}
              pins={pins.length}
              canMove={false}
              unread
              working={false}
              botName="Growth Analyst"
              paint={tint}
              actions={noop}
            />
          ))}
      <View className="mt-2.5">
        <SectionHeading
          title="Subthreads"
          folded={false}
          onToggle={() => {}}
          filter={filter}
          onFilter={setFilter}
        />
      </View>
      {rest.map((row, index) => (
        <SubthreadListRow
          key={row.id}
          row={row}
          group="rest"
          index={index}
          pins={pins.length}
          canMove={false}
          unread={false}
          working={index === 0}
          botName="Growth Analyst"
          driverName={row.driver === "bot" ? "Growth Analyst" : undefined}
          paint={tint}
          actions={noop}
        />
      ))}
      <SectionHeading title="Subthreads" filter="bot" onFilter={() => {}} />
      <NoHits>{DRIVER_FILTER_EMPTY.bot}</NoHits>
      {undo ? (
        <UndoToast
          message="Subthread archived"
          onUndo={() => setUndo(false)}
          onClose={() => setUndo(false)}
        />
      ) : null}
    </View>
  );
}
