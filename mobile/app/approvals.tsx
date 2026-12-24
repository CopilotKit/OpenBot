import { Redirect, router, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { TextArea } from "heroui-native/text-area";
import { TextField } from "heroui-native/text-field";
import { type ReactNode, useEffect, useState } from "react";
import { Pressable, View } from "react-native";
import {
  type ApprovalInbox,
  type CheckInItem,
  ME,
  ORGANIZATION_ID,
  type Task,
} from "../src/api";
import {
  decideApproval,
  respondToQuestion,
} from "../src/api/generated/approvals/approvals";
import { answerPausedRun } from "../src/api/generated/tasks/tasks";
import { ApiError } from "../src/api/request";
import {
  type ApprovalChange,
  actionDetails,
  approvalCaption,
  approvalChange,
  approvalChoices,
  approvalShareText,
  approvalTitle,
  decisionLabel,
  isShare,
  type PhoneDecision,
  shareForBot,
} from "../src/approval-words";
import { ShareText } from "../src/approval-lines";
import { authClient } from "../src/auth";
import { SwipeItemRow, TaskRow } from "../src/check-ins";
import {
  BotOrb,
  cn,
  EmptyState,
  Icon,
  ListRow,
  Notice,
  Refresh,
  RowGlyph,
  Screen,
  ScreenList,
  Text,
  Toggle,
  UndoBar,
} from "../src/components";
import { Badge } from "../src/gallery/frame";
import {
  IconBell,
  IconChevronDown,
  IconChevronRight,
  IconListCheck,
} from "../src/icons";
import { pushTurnedOn, registerPush } from "../src/notifications";
import { queries } from "../src/queries";
import {
  isPauseVerdict,
  PAUSE_ANSWERS,
  PAUSE_ORDER,
  type PauseChoice,
  pausedAfter,
  pausedOutcomeOf,
  pausedOutcomeSaid,
} from "../src/run-paused";
import {
  NOTHING_NEEDS_YOU,
  sectionHeading,
  type TaskEntry,
  type TaskSection,
} from "../src/task-list";
import { useLoad } from "../src/use-load";
import { usePendingHides } from "../src/use-pending-hides";
import { usePull } from "../src/use-pull";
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
export default function TasksScreen() {
  const { requestId, itemId } = useLocalSearchParams<{
    requestId?: string;
    itemId?: string;
  }>();
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  // What each paused run answered here says, by its id, until the list read again drops it.
  const [pausedSaid, setPausedSaid] = useState<Record<string, string>>({});
  // Undefined until this phone has said, so the switch doesn't show for a moment on a phone that is told.
  const [pushOn, setPushOn] = useState<boolean>();
  const [turningOn, setTurningOn] = useState(false);
  const [doneOpen, setDoneOpen] = useState(false);
  // Said as it is on this phone, not as it was before the app last started.
  useEffect(() => {
    void pushTurnedOn()
      .then(setPushOn)
      .catch(() => {});
  }, []);
  /** The switch moves at once; the row goes once the phone and OpenBot have it, and the switch goes back if not. */
  function turnOnNotifications() {
    setTurningOn(true);
    setError("");
    void registerPush()
      .then(() => setPushOn(true))
      .catch((failure) =>
        setError(
          failure instanceof Error
            ? failure.message
            : "Couldn't turn on notifications. Try again.",
        ),
      )
      .finally(() => setTurningOn(false));
  }
  // The same reads as the tab's badge (../src/waiting-count.ts), so the two always agree.
  const tasks = useTaskList(signedIn);
  const pull = usePull(...tasks.refreshes);
  // Each Bot by its name: the list carries only its id.
  const bots = useLoad(queries.bots(), signedIn);
  const botName = (id: string) => bots.data?.find((bot) => bot.id === id)?.name;
  const botSeed = (id: string) =>
    bots.data?.find((bot) => bot.id === id)?.avatarSeed || id;

  // An item swiped away is gone from the list at once, and sent once Undo has gone (../src/pending-hide.ts).
  const { hides, waiting, hidden } = usePendingHides(
    tasks.items.data?.map((item) => item.id),
    setError,
  );
  if (!session && !isPending) return <Redirect href="/" />;

  async function decide(id: string, decision: PhoneDecision) {
    setBusy(id);
    setError("");
    try {
      await decideApproval(ORGANIZATION_ID, ME, id, { decision });
      await tasks.inbox.refresh();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not save your decision.",
      );
    } finally {
      setBusy("");
    }
  }
  /**
   * Keep going or Stop here for a run paused at its limit (answerPausedRun). Its answer, or that it was answered
   * already or can't carry on, is said on its entry until the list read again drops it.
   */
  async function answerPaused(id: string, choice: PauseChoice) {
    setBusy(id);
    setError("");
    let failure: unknown = null;
    try {
      await answerPausedRun(ORGANIZATION_ID, id, { choice });
    } catch (caught) {
      failure = caught;
    }
    const outcome = pausedOutcomeOf(
      failure instanceof ApiError ? failure : failure ? {} : null,
      choice,
    );
    if (outcome) {
      setPausedSaid((said) => ({ ...said, [id]: pausedOutcomeSaid(outcome) }));
      await tasks.server.refresh();
    } else
      setError(
        failure instanceof Error
          ? failure.message
          : "Couldn't send your answer. Try again.",
      );
    setBusy("");
  }
  async function respond(id: string) {
    setBusy(id);
    setError("");
    try {
      await respondToQuestion(ORGANIZATION_ID, ME, id, {
        response: answers[id] ?? "",
      });
      await tasks.inbox.refresh();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not send your answer.",
      );
    } finally {
      setBusy("");
    }
  }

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
      // In the web card's words: what the Bot wants to do, why it asks, and what would change.
      const change = approvalChange(
        request.action.target,
        request.action.toolRef,
      );
      // A share says what, with whom and why in its caption, and its text on request, never its fields.
      const shared = approvalShareText(request.action);
      const details =
        change || isShare(request.action)
          ? []
          : actionDetails(request.action.target, request.action.args);
      // Exactly the answers the server takes on it, where it says (`allowedDecisions`).
      const choices = approvalChoices(request.action, request.allowedDecisions);
      // Allow once and Deny side by side (I did it myself and Don't do it for a hand-off); the standing answers,
      // when the server takes them, quieter under them.
      const lasting = (choice: PhoneDecision) =>
        choice === "allow_always" || choice === "allow_conversation";
      const main = choices.filter((choice) => !lasting(choice));
      const standing = choices.filter(lasting);
      const name = botName(request.action.botId);
      return (
        <Item
          first={first}
          highlighted={request.id === requestId}
          seed={botSeed(request.action.botId)}
          name={name ?? "Bot"}
        >
          {entry.speed === "now" ? <NowMark /> : null}
          <Text variant="label">{approvalTitle(request.action, name)}</Text>
          {approvalCaption(request.action) ? (
            <Text tone="muted" className="text-sm leading-5">
              {approvalCaption(request.action)}
            </Text>
          ) : null}
          {change ? <ChangeRows change={change} /> : null}
          {shared ? (
            <ShareText text={shared} forBot={shareForBot(request.action)} />
          ) : null}
          {details.length > 0 ? (
            <View className="mt-1 gap-1.5">
              {details.map((line) => (
                <View key={line.label} className="flex-row gap-3">
                  <Text tone="muted" className="w-20 text-sm leading-5">
                    {line.label}
                  </Text>
                  <Text className="flex-1 text-sm leading-5">{line.value}</Text>
                </View>
              ))}
            </View>
          ) : null}
          {/* Only the answers the server takes: no "Always allow" where it always asks. */}
          <View className="mt-2 flex-row gap-2">
            {main.map((choice) => (
              <Button
                key={choice}
                size="sm"
                className="flex-1"
                variant={choice === "deny" ? "secondary" : "primary"}
                isDisabled={Boolean(busy)}
                onPress={() => {
                  void decide(request.id, choice);
                }}
              >
                {decisionLabel(request.action, choice)}
              </Button>
            ))}
          </View>
          {standing.map((choice) => (
            <Button
              key={choice}
              size="sm"
              variant="ghost"
              isDisabled={Boolean(busy)}
              onPress={() => {
                void decide(request.id, choice);
              }}
            >
              {decisionLabel(request.action, choice)}
            </Button>
          ))}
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
          name={botName(question.botId) ?? "Bot"}
        >
          {entry.speed === "now" ? <NowMark /> : null}
          <Text variant="caption" tone="muted">
            {botName(question.botId) ?? "A Bot"} asks
          </Text>
          <Text variant="label">{question.question}</Text>
          {question.why ? (
            <Text tone="muted" className="text-sm leading-5">
              {question.why}
            </Text>
          ) : null}
          <View className="mt-2 gap-2">
            <TextField>
              <TextArea
                accessibilityLabel="Your answer"
                placeholder="Your answer"
                value={answers[question.id] ?? ""}
                onChangeText={(answer) =>
                  setAnswers((current) => ({
                    ...current,
                    [question.id]: answer,
                  }))
                }
              />
            </TextField>
            <Button
              size="sm"
              className="self-end"
              isDisabled={Boolean(busy) || !answers[question.id]?.trim()}
              onPress={() => {
                void respond(question.id);
              }}
            >
              {busy === question.id ? "Sending…" : "Send answer"}
            </Button>
          </View>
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
              seedOf={botSeed}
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
      const conversationId = said.conversationId;
      const paused = said.state === "needs_you" ? said.pausedRun : null;
      if (paused) {
        // A run nobody was watching, paused at its limit: how far it got, and Keep going and Stop here on the entry,
        // as an approval's answers are, whether or not it has a conversation to open.
        const verdict = isPauseVerdict(paused.verdict)
          ? paused.verdict
          : "progressing";
        const outcome = pausedSaid[paused.id];
        return (
          <Item
            first={first}
            highlighted={said.sourceId === itemId}
            seed={holder?.avatarSeed || holder?.id || said.sourceId}
            name={holder?.name ?? "Bot"}
          >
            {entry.speed === "now" ? <NowMark /> : null}
            <Text variant="label">{said.title}</Text>
            {paused.summary || said.detail ? (
              <Text tone="muted" className="text-sm leading-5">
                {paused.summary || said.detail}
              </Text>
            ) : null}
            <Text variant="caption" tone="muted">
              {[
                paused.host.title,
                pausedAfter({
                  steps: paused.steps,
                  reason:
                    paused.reason === "cost_limit"
                      ? "cost_limit"
                      : "step_limit",
                }),
              ]
                .filter(Boolean)
                .join(" · ")}
            </Text>
            {outcome ? (
              <Text className="mt-1 text-sm leading-5">{outcome}</Text>
            ) : (
              <View className="mt-2 flex-row gap-2">
                {PAUSE_ORDER[verdict].map((choice, index) => (
                  <Button
                    key={choice}
                    size="sm"
                    className="flex-1"
                    variant={index === 0 ? "primary" : "secondary"}
                    isDisabled={Boolean(busy)}
                    accessibilityState={{ busy: busy === paused.id }}
                    onPress={() => {
                      void answerPaused(paused.id, choice);
                    }}
                  >
                    {PAUSE_ANSWERS[choice].label}
                  </Button>
                ))}
              </View>
            )}
            {conversationId ? (
              <Button
                size="sm"
                variant="ghost"
                className="self-start"
                onPress={() =>
                  router.push({
                    pathname: "/conversation",
                    params: {
                      channelId: conversationId,
                      ...(holder ? { agentId: holder.id } : {}),
                    },
                  })
                }
              >
                Look at it
              </Button>
            ) : null}
          </Item>
        );
      }
      return (
        <Item
          first={first}
          highlighted={said.sourceId === itemId}
          seed={holder?.avatarSeed || holder?.id || said.sourceId}
          name={holder?.name ?? "Bot"}
        >
          {entry.speed === "now" ? <NowMark /> : null}
          <Text variant="label">{said.title}</Text>
          {said.detail ? (
            <Text tone="muted" className="text-sm leading-5">
              {said.detail}
            </Text>
          ) : null}
          {conversationId ? (
            <Button
              size="sm"
              variant="secondary"
              className="mt-2 self-start"
              onPress={() =>
                router.push({
                  pathname: "/conversation",
                  params: {
                    channelId: conversationId,
                    ...(holder ? { agentId: holder.id } : {}),
                  },
                })
              }
            >
              Open
            </Button>
          ) : null}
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
        extraData={`${busy}:${JSON.stringify(answers)}:${JSON.stringify(pausedSaid)}:${bots.updatedAt}:${[...hidden].join(",")}:${doneOpen}`}
        ListHeaderComponent={
          problem || pushOn === false ? (
            <View>
              {problem ? (
                <View className="px-4 pb-2">
                  <Notice message={problem} />
                </View>
              ) : null}
              {pushOn === false ? (
                <ListRow
                  leading={<RowGlyph icon={IconBell} />}
                  title="Allow notifications"
                  description="Get told when a Bot finishes or needs you."
                  trailing={
                    <Toggle
                      value={turningOn}
                      onValueChange={(on) => {
                        if (on && !turningOn) turnOnNotifications();
                      }}
                      label="Allow notifications"
                    />
                  }
                />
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

type Approval = NonNullable<ApprovalInbox["requests"]>[number];
type Question = ApprovalInbox["questions"][number];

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
  name,
  first,
  highlighted,
  children,
}: {
  seed: string;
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
        <BotOrb seed={seed} name={name} size={40} />
        <View className="flex-1 gap-1">{children}</View>
      </View>
    </View>
  );
}

/**
 * A settings change while it waits: its summary, each setting before over after (stacked, so a long
 * value wraps), and who it reaches. The after is what would be, not yet what is. A routine's Run now
 * changes nothing, so its rows are drawn as values: what the run does and where it posts.
 */
function ChangeRows({ change }: { change: ApprovalChange }) {
  return (
    <View className="gap-2">
      <Text>{change.summary}</Text>
      {change.rows.length > 0 ? (
        <View className="overflow-hidden rounded-md border border-border">
          {change.rows.map((row, index) => (
            <View
              key={row.label}
              className={cn(
                "gap-1 px-3 py-2.5",
                index > 0 && "border-t border-border",
              )}
            >
              <Text variant="caption" tone="muted">
                {row.label}
              </Text>
              {change.values ? (
                <Text>{row.after}</Text>
              ) : (
                <>
                  <Text
                    tone="muted"
                    className={cn(row.before !== null && "line-through")}
                  >
                    {row.before ?? "Not set"}
                  </Text>
                  <Text accessible={false} tone="muted">
                    ↓
                  </Text>
                  <Text className="font-semibold">
                    {row.after ?? "Not set"}
                  </Text>
                </>
              )}
            </View>
          ))}
        </View>
      ) : null}
      {change.affected ? (
        <View className="gap-0.5">
          <Text variant="caption" tone="muted">
            {change.affected.summary}
          </Text>
          {change.affected.people.length > 0 ? (
            <Text className="text-sm">
              {change.affected.people.join(", ")}
              {change.affected.more > 0
                ? ` and ${change.affected.more} more`
                : ""}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
