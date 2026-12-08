import { Redirect, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { TextArea } from "heroui-native/text-area";
import { TextField } from "heroui-native/text-field";
import { type ReactNode, useEffect, useState } from "react";
import { View } from "react-native";
import { type ApprovalInbox, ME, ORGANIZATION_ID } from "../src/api";
import {
  decideApproval,
  respondToQuestion,
} from "../src/api/generated/approvals/approvals";
import {
  type ApprovalChange,
  approvalCaption,
  approvalChange,
  approvalChoices,
  approvalDetails,
  approvalTitle,
  decisionLabel,
  type PhoneDecision,
} from "../src/approval-words";
import { authClient } from "../src/auth";
import {
  askWhyNotUseful,
  hideItem,
  ItemRow,
  notUsefulItem,
  startItem,
  TaskRow,
  usefulItem,
} from "../src/check-ins";
import {
  BotOrb,
  cn,
  EmptyState,
  ListRow,
  Notice,
  Refresh,
  RowGlyph,
  Screen,
  ScreenList,
  Text,
  Toggle,
} from "../src/components";
import { IconBell } from "../src/icons";
import { pushTurnedOn, registerPush } from "../src/notifications";
import { queries } from "../src/queries";
import { useAction } from "../src/use-action";
import { useLoad } from "../src/use-load";
import { usePull } from "../src/use-pull";

/** The name over one kind of what waits, on the line the rows' words start on. */
function Kind({ children }: { children: string }) {
  return (
    <Text
      variant="caption"
      tone="muted"
      accessibilityRole="header"
      className="px-4 pt-6 pb-1 font-medium"
    >
      {children}
    </Text>
  );
}

/**
 * Notifications: everything that waits on the person, and the switch that has this phone told. The switch is the
 * first row while this phone isn't told, and goes once it is: it is there to be turned on, and a phone turns its
 * notifications off in its own settings. Under it, by kind: what the person's Bots want to do and asked first about, each with only
 * the answers the server takes, and the questions they asked; what the Bots' check-ins found that the person
 * hasn't started or hidden; and the tasks started from those that wait on the person. Each is a row like a
 * chat's, under its Bot's orb. A notification opens it, at the approval or question it is about, which is
 * ringed. It was two places, the approval inbox and the Needs you tab.
 */
export default function ApprovalsScreen() {
  const { requestId } = useLocalSearchParams<{ requestId?: string }>();
  const { data: session, isPending } = authClient.useSession();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [answers, setAnswers] = useState<Record<string, string>>({});
  // Undefined until this phone has said, so the switch doesn't show for a moment on a phone that is told.
  const [pushOn, setPushOn] = useState<boolean>();
  const [turningOn, setTurningOn] = useState(false);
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
  // The same reads as the tab's badge (../src/waiting-count.ts), so the two always agree: read again when the
  // socket says what waits on the person changed, and on a pull.
  const inbox = useLoad(queries.approvalInbox(), Boolean(session));
  const action = useAction();
  const items = useLoad(queries.checkIns(), Boolean(session));
  const tasks = useLoad(queries.waitingTasks(), Boolean(session));
  const pull = usePull(inbox.refresh, items.refresh, tasks.refresh);
  // Each Bot by its name: the list carries only its id.
  const bots = useLoad(queries.bots(), Boolean(session));
  const botName = (id: string) => bots.data?.find((bot) => bot.id === id)?.name;
  const botSeed = (id: string) =>
    bots.data?.find((bot) => bot.id === id)?.avatarSeed || id;
  if (!session && !isPending) return <Redirect href="/" />;
  async function decide(id: string, decision: PhoneDecision) {
    setBusy(id);
    setError("");
    try {
      await decideApproval(ORGANIZATION_ID, ME, id, { decision });
      await inbox.refresh();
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
  async function respond(id: string) {
    setBusy(id);
    setError("");
    try {
      await respondToQuestion(ORGANIZATION_ID, ME, id, {
        response: answers[id] ?? "",
      });
      await inbox.refresh();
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
  const pending = inbox.data?.requests.filter(
    (request) => request.status === "pending",
  );
  const questions = inbox.data?.questions ?? [];
  const found = items.data ?? [];
  const waiting = tasks.data ?? [];
  const asked = (pending?.length ?? 0) + questions.length;
  const read = Boolean(inbox.data && items.data && tasks.data);
  const empty = read && !asked && !found.length && !waiting.length;
  const problem =
    error ||
    action.error ||
    inbox.error ||
    items.error ||
    tasks.error ||
    undefined;
  /*
   * Everything that waits, in its order, as one virtualized list: only the rows near the screen are drawn, however
   * many check-in items wait.
   */
  const entries: Entry[] = [
    ...(asked
      ? [{ kind: "heading" as const, key: "h:asked", text: KIND_ASKED }]
      : []),
    ...(pending ?? []).map((request, index) => ({
      kind: "approval" as const,
      key: `a:${request.id}`,
      request,
      first: index === 0,
    })),
    ...questions.map((question, index) => ({
      kind: "question" as const,
      key: `q:${question.id}`,
      question,
      first: !pending?.length && index === 0,
    })),
    ...(found.length
      ? [{ kind: "heading" as const, key: "h:found", text: KIND_FOUND }]
      : []),
    ...found.map((item) => ({
      kind: "item" as const,
      key: `i:${item.id}`,
      item,
    })),
    ...(waiting.length
      ? [{ kind: "heading" as const, key: "h:tasks", text: KIND_TASKS }]
      : []),
    ...waiting.map((task) => ({
      kind: "task" as const,
      key: `t:${task.id}`,
      task,
    })),
  ];
  return (
    <Screen>
      {/* Rows run the width of the screen, as the Chats and Bots lists do. */}
      <ScreenList
        keyboardAware
        className="flex-1"
        contentInsetAdjustmentBehavior="automatic"
        contentContainerClassName="pt-2 pb-12"
        refreshControl={
          <Refresh refreshing={pull.refreshing} onRefresh={pull.onRefresh} />
        }
        data={entries}
        keyExtractor={(entry) => entry.key}
        // Typed answers and the decision on its way redraw the rows they belong to.
        extraData={`${busy}:${action.busy}:${JSON.stringify(answers)}:${bots.updatedAt}`}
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
              icon={IconBell}
              title="Nothing needs you"
              description="When a Bot asks you something or finds something for you, it shows up here."
            />
          ) : undefined
        }
        renderItem={({ item: entry }) => {
          if (entry.kind === "heading") return <Kind>{entry.text}</Kind>;
          if (entry.kind === "approval") {
            const { request, first: firstOne } = entry;
            // In the web card's words: what the Bot wants to do, why it asks, and what would change.
            const change = approvalChange(request.action.target);
            const details = change ? [] : approvalDetails(request.action.args);
            const choices = approvalChoices(request.action);
            // Allow once and Deny side by side (I did it myself and Don't do it for a hand-off); the standing answers,
            // when the server takes them, quieter under them.
            const lasting = (choice: PhoneDecision) =>
              choice === "allow_always" || choice === "allow_conversation";
            const main = choices.filter((choice) => !lasting(choice));
            const standing = choices.filter(lasting);
            const name = botName(request.action.botId);
            return (
              <Item
                first={firstOne}
                highlighted={request.id === requestId}
                seed={botSeed(request.action.botId)}
                name={name ?? "Bot"}
              >
                <Text variant="label">
                  {approvalTitle(request.action, name)}
                </Text>
                {approvalCaption(request.action) ? (
                  <Text tone="muted" className="text-sm leading-5">
                    {approvalCaption(request.action)}
                  </Text>
                ) : null}
                {change ? <ChangeRows change={change} /> : null}
                {details.length > 0 ? (
                  <View className="mt-1 gap-1.5">
                    {details.map((line) => (
                      <View key={line.label} className="flex-row gap-3">
                        <Text tone="muted" className="w-20 text-sm leading-5">
                          {line.label}
                        </Text>
                        <Text className="flex-1 text-sm leading-5">
                          {line.value}
                        </Text>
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
            const { question, first: firstOne } = entry;
            return (
              <Item
                first={firstOne}
                highlighted={question.id === requestId}
                seed={botSeed(question.botId)}
                name={botName(question.botId) ?? "Bot"}
              >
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
            const { item } = entry;
            return (
              <ItemRow
                item={item}
                botName={botName(item.botId) ?? "A Bot"}
                seed={botSeed(item.botId)}
                busy={action.busy}
                onStart={() => {
                  void action.run(`start:${item.id}`, async () => {
                    await startItem(item);
                    void items.refresh();
                    void tasks.refresh();
                  });
                }}
                onHide={() => {
                  void action.run(`hide:${item.id}`, async () => {
                    await hideItem(item);
                    await items.refresh();
                  });
                }}
                onUseful={() => {
                  void action.run(`useful:${item.id}`, async () => {
                    await usefulItem(item);
                    await items.refresh();
                  });
                }}
                onNotUseful={() =>
                  askWhyNotUseful((reasons) => {
                    void action.run(`not-useful:${item.id}`, async () => {
                      await notUsefulItem(item, reasons);
                      await items.refresh();
                    });
                  })
                }
              />
            );
          }
          const { task } = entry;
          return (
            <TaskRow
              task={task}
              botName={botName(task.botId) ?? "A Bot"}
              seed={botSeed(task.botId)}
            />
          );
        }}
      />
    </Screen>
  );
}

const KIND_ASKED = "Approvals and questions";
const KIND_FOUND = "From proactivity";
const KIND_TASKS = "Tasks";

type Approval = NonNullable<ApprovalInbox["requests"]>[number];
type Question = ApprovalInbox["questions"][number];
type CheckInItem = Parameters<typeof startItem>[0];
type WaitingTask = Parameters<typeof TaskRow>[0]["task"];

/** One row of what waits on the person, in the order the screen shows them. */
type Entry =
  | { kind: "heading"; key: string; text: string }
  | { kind: "approval"; key: string; request: Approval; first: boolean }
  | { kind: "question"; key: string; question: Question; first: boolean }
  | { kind: "item"; key: string; item: CheckInItem }
  | { kind: "task"; key: string; task: WaitingTask };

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
 * value wraps), and who it reaches. The after is what would be, not yet what is.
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
              <Text
                tone="muted"
                className={cn(row.before !== null && "line-through")}
              >
                {row.before ?? "Not set"}
              </Text>
              <Text accessible={false} tone="muted">
                ↓
              </Text>
              <Text className="font-semibold">{row.after ?? "Not set"}</Text>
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
