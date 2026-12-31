import { Redirect, useLocalSearchParams } from "expo-router";
import { type ReactNode, useState } from "react";
import { Pressable, View } from "react-native";
import type { CheckInItem, Task } from "../src/api";
import { authClient } from "../src/auth";
import { SwipeItemRow, TaskRow } from "../src/check-ins";
import {
  BotOrb,
  cn,
  EmptyState,
  Icon,
  Notice,
  Refresh,
  Screen,
  ScreenList,
  Text,
  UndoBar,
} from "../src/components";
import { Badge } from "../src/gallery/frame";
import { IconChevronDown, IconChevronRight, IconListCheck } from "../src/icons";
import { InboxScreen } from "../src/inbox/inbox-screen";
import { PushRow, usePushSwitch } from "../src/push-switch";
import { queries } from "../src/queries";
import {
  type Approval,
  ApprovalCard,
  ListedCard,
  PausedCard,
  type Question,
  QuestionCard,
  useAnswering,
} from "../src/task-cards";
import {
  NOTHING_NEEDS_YOU,
  sectionHeading,
  type TaskEntry,
  type TaskSection,
} from "../src/task-list";
import { useLoad } from "../src/use-load";
import { usePendingHides } from "../src/use-pending-hides";
import { usePull } from "../src/use-pull";
import { useRedesign } from "../src/use-redesign";
import { useTaskList } from "../src/use-task-list";

/** The heading over one part of the list, with how many are in it, on the line the rows' words start on. */
function Heading({
  text,
  folded,
  onPress,
}: {
  text: string;
  /** Done folds: pressed, it opens or closes. */
  folded?: boolean;
  onPress?: () => void;
}) {
  const words = (
    <Text
      variant="caption"
      tone="muted"
      accessibilityRole="header"
      className="font-medium"
    >
      {text}
    </Text>
  );
  if (!onPress) return <View className="px-4 pt-6 pb-1">{words}</View>;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: !folded }}
      accessibilityLabel={text}
      onPress={onPress}
      className="flex-row items-center gap-1 px-4 pt-6 pb-1 active:opacity-60"
    >
      {words}
      <Icon
        icon={folded ? IconChevronRight : IconChevronDown}
        size={14}
        color="accent-muted"
      />
    </Pressable>
  );
}

/**
 * Tasks, the tab: everything that waits on the person and everything their Bots are doing for them, as the web app's
 * Tasks tab lists it and Claude Duet's Tasks does (src/task-list.ts): Needs you (Now first), Being handled, and Done
 * (today's, folded). Needs you holds what Bots asked to approve, each with only the answers the server takes; the
 * questions they asked; what proactivity raised, each a card that swipes right to Work on it and left to hide it (with
 * Undo), and keeps Useful and Not useful; and the tasks that wait on the person. Each is a row like a chat's, under its
 * Bot's orb.
 *
 * The switch that has this phone told is the first row while it isn't, and goes once it is. A notification opens this
 * tab at what it is about, ringed: an approval (`requestId`) or an item (`itemId`). It was Notifications, and before
 * that the approval inbox and the Needs you tab.
 */
export default function TasksOrInbox() {
  const { data: session } = authClient.useSession();
  // In the new design this address is Inbox (../src/inbox/inbox-screen.tsx), so every old link and notification
  // that opens Tasks opens Inbox. With it off, Tasks as it was.
  return useRedesign(Boolean(session)).on ? <InboxScreen /> : <TasksScreen />;
}

function TasksScreen() {
  const { requestId, itemId } = useLocalSearchParams<{
    requestId?: string;
    itemId?: string;
  }>();
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session);
  const [doneOpen, setDoneOpen] = useState(false);
  // The same reads as the tab's badge (../src/waiting-count.ts), so the two always agree.
  const tasks = useTaskList(signedIn);
  // Approving, answering and a paused run's Keep going, as every screen with these cards does (../src/task-cards.tsx).
  const answering = useAnswering({
    refreshApprovals: tasks.inbox.refresh,
    refreshList: tasks.server.refresh,
  });
  const { error, setError } = answering;
  const push = usePushSwitch(setError);
  const pull = usePull(...tasks.refreshes);
  // Each Bot by its name: the list carries only its id.
  const bots = useLoad(queries.bots(), signedIn);
  const botName = (id: string) => bots.data?.find((bot) => bot.id === id)?.name;
  const botSeed = (id: string) =>
    bots.data?.find((bot) => bot.id === id)?.avatarSeed || id;
  const botFinishOf = (id: string) =>
    bots.data?.find((bot) => bot.id === id)?.finish;

  // An item swiped away is gone from the list at once, and sent once Undo has gone (../src/pending-hide.ts).
  const { hides, waiting, hidden } = usePendingHides(
    tasks.items.data?.map((item) => item.id),
    setError,
  );
  if (!session && !isPending) return <Redirect href="/" />;

  const list = tasks.list;
  const shown = (section: TaskSection) =>
    (list?.[section] ?? []).filter(
      (entry) =>
        !(
          (entry.kind === "item" && hidden.has(entry.record.id)) ||
          (entry.kind === "listed" &&
            entry.record.kind === "item" &&
            hidden.has(entry.record.sourceId))
        ),
    );
  const needsYou = shown("needs_you");
  const handled = shown("being_handled");
  const done = shown("done");
  const empty =
    Boolean(list) && !needsYou.length && !handled.length && !done.length;
  const problem = error || tasks.error || undefined;

  /*
   * Everything, in its order, as one virtualized list: only the rows near the screen are drawn, however many wait.
   * Needs you's heading shows once anything else does, so the person sees it is empty rather than missing.
   */
  const rows: Row[] = empty
    ? []
    : [
        {
          kind: "heading",
          key: "h:needs_you",
          text: sectionHeading("needs_you", needsYou.length),
        },
        ...(needsYou.length
          ? needsYou.map((entry, index) => ({
              kind: "entry" as const,
              key: entry.key,
              entry,
              first: index === 0,
            }))
          : [{ kind: "none" as const, key: "none:needs_you" }]),
        ...(handled.length
          ? [
              {
                kind: "heading" as const,
                key: "h:being_handled",
                text: sectionHeading("being_handled", handled.length),
              },
              ...handled.map((entry, index) => ({
                kind: "entry" as const,
                key: entry.key,
                entry,
                first: index === 0,
              })),
            ]
          : []),
        ...(done.length
          ? [
              {
                kind: "heading" as const,
                key: "h:done",
                text: sectionHeading("done", done.length),
                fold: true,
              },
              ...(doneOpen
                ? done.map((entry, index) => ({
                    kind: "entry" as const,
                    key: entry.key,
                    entry,
                    first: index === 0,
                  }))
                : []),
            ]
          : []),
      ];

  const renderEntry = (entry: TaskEntry, first: boolean) => {
    if (entry.kind === "approval") {
      const request = entry.record as Approval;
      const name = botName(request.action.botId);
      return (
        <Item
          first={first}
          highlighted={request.id === requestId}
          seed={botSeed(request.action.botId)}
          finish={botFinishOf(request.action.botId)}
          name={name ?? "Bot"}
        >
          {entry.speed === "now" ? <NowMark /> : null}
          <ApprovalCard
            request={request}
            botName={name}
            answering={answering}
          />
        </Item>
      );
    }
    if (entry.kind === "question") {
      const question = entry.record as Question;
      return (
        <Item
          first={first}
          highlighted={question.id === requestId}
          seed={botSeed(question.botId)}
          finish={botFinishOf(question.botId)}
          name={botName(question.botId) ?? "Bot"}
        >
          {entry.speed === "now" ? <NowMark /> : null}
          <QuestionCard
            question={question}
            botName={botName(question.botId)}
            answering={answering}
          />
        </Item>
      );
    }
    if (entry.kind === "item") {
      const item = entry.record as CheckInItem;
      return (
        <View>
          {first ? null : <View className="ml-17 h-px bg-border" />}
          <View
            className={cn(
              item.id === itemId &&
                "mx-2 overflow-hidden rounded-lg border-2 border-focus",
            )}
          >
            <SwipeItemRow
              item={item}
              botName={botName(item.botId) ?? "A Bot"}
              seed={botSeed(item.botId)}
              finish={botFinishOf(item.botId)}
              seedOf={botSeed}
              finishOf={botFinishOf}
              now={entry.speed === "now"}
              onHide={() => hides.hide({ id: item.id, title: item.title })}
            />
          </View>
        </View>
      );
    }
    if (entry.kind === "listed") {
      // One the server lists that this phone holds no record of (a stalled hand-off, or a kind newer than this app):
      // its own words, under the Bot that holds it, and the way to where it is worked on.
      const said = entry.record;
      const holder = said.bots?.[0];
      const paused = said.state === "needs_you" ? said.pausedRun : null;
      return (
        <Item
          first={first}
          highlighted={said.sourceId === itemId}
          seed={holder?.avatarSeed || holder?.id || said.sourceId}
          finish={botFinishOf(holder?.id || said.sourceId)}
          name={holder?.name ?? "Bot"}
        >
          {entry.speed === "now" ? <NowMark /> : null}
          {paused ? (
            <PausedCard said={said} paused={paused} answering={answering} />
          ) : (
            <ListedCard said={said} />
          )}
        </Item>
      );
    }
    const task = entry.record as Task;
    return (
      <View>
        {first ? null : <View className="ml-17 h-px bg-border" />}
        <TaskRow
          task={task}
          botName={botName(task.botId) ?? "A Bot"}
          seed={botSeed(task.botId)}
          finish={botFinishOf(task.botId)}
        />
      </View>
    );
  };

  return (
    <Screen>
      {/* Rows run the width of the screen, as the Chats and Bots lists do. */}
      <ScreenList
        keyboardAware
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="pt-2 pb-24"
        refreshControl={
          <Refresh refreshing={pull.refreshing} onRefresh={pull.onRefresh} />
        }
        data={rows}
        keyExtractor={(row) => row.key}
        // Typed answers, the decision on its way and a hide waiting redraw the rows they belong to.
        extraData={`${answering.key}:${bots.updatedAt}:${[...hidden].join(",")}:${doneOpen}`}
        ListHeaderComponent={
          problem || push.on === false ? (
            <View>
              {problem ? (
                <View className="px-4 pb-2">
                  <Notice message={problem} />
                </View>
              ) : null}
              {push.on === false ? (
                <PushRow title="Allow notifications" push={push} />
              ) : null}
            </View>
          ) : undefined
        }
        ListEmptyComponent={
          empty ? (
            <EmptyState
              icon={IconListCheck}
              title={NOTHING_NEEDS_YOU}
              description="When a Bot asks you something, finds something for you or works on something, it shows up here."
            />
          ) : undefined
        }
        renderItem={({ item: row }) => {
          if (row.kind === "heading")
            return row.fold ? (
              <Heading
                text={row.text}
                folded={!doneOpen}
                onPress={() => setDoneOpen((open) => !open)}
              />
            ) : (
              <Heading text={row.text} />
            );
          if (row.kind === "none")
            return (
              <Text tone="muted" className="px-4 py-3 text-sm">
                {NOTHING_NEEDS_YOU}.
              </Text>
            );
          return renderEntry(row.entry, row.first);
        }}
      />
      {waiting ? (
        <UndoBar
          message={`Hidden: ${waiting.title}`}
          onUndo={() => hides.undo()}
        />
      ) : null}
    </Screen>
  );
}

/** One row of the list, in the order the screen shows them. */
type Row =
  | { kind: "heading"; key: string; text: string; fold?: boolean }
  | { kind: "none"; key: string }
  | { kind: "entry"; key: string; entry: TaskEntry; first: boolean };

/** It can't wait for the morning brief: the mark over an approval or a question the server says is Now, as an item's. */
function NowMark() {
  return <Badge tone="caution">Now</Badge>;
}

/**
 * One approval or question, as a chat's row: the Bot's orb, and what it asks beside it. A hairline
 * parts it from the one above, from the text's edge as the platform's lists draw it. The one a
 * notification opened is ringed in the scheme's `ring`.
 */
function Item({
  seed,
  finish,
  name,
  first,
  highlighted,
  children,
}: {
  seed: string;
  /** The finish the Bot saved, drawn with `seed`. */
  finish: string | null | undefined;
  name: string;
  first: boolean;
  highlighted: boolean;
  children: ReactNode;
}) {
  return (
    <View>
      {first ? null : <View className="ml-17 h-px bg-border" />}
      <View
        className={cn(
          "flex-row gap-3 px-4 py-4",
          highlighted && "mx-2 rounded-lg border-2 border-focus px-2",
        )}
      >
        <BotOrb seed={seed} finish={finish} name={name} size={40} />
        <View className="flex-1 gap-1">{children}</View>
      </View>
    </View>
  );
}
