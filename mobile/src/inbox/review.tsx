import { Button } from "heroui-native/button";
import { View } from "react-native";
import type { ApprovalInbox, CheckInItem } from "../api";
import { ItemReview } from "../check-ins";
import { Text } from "../components";
import { INBOX_WORDS } from "../shared-copy/inbox-words";
import {
  type Answering,
  ApprovalCard,
  ListedCard,
  openConversation,
  PausedCard,
  QuestionCard,
} from "../task-cards";
import { holderOf, type InboxEntry } from "./inbox-model";

/**
 * What a row shows once opened: the card it is answered on, the same card Tasks draws (../task-cards.tsx), found by
 * what the entry is (`kind` and `sourceId`). One the phone holds no record of yet is drawn from the server's words,
 * with the way to where it is worked on. Nothing here starts work unasked: Work on it, Allow and Send are buttons.
 *
 * Under the card, Later or Bring back where the entry stands for a request (`requests` on the server), and what a Bot
 * claims of it (`looksDone`).
 */
export function InboxReview({
  entry,
  approvals,
  items,
  answering,
  onDismissItem,
  later,
}: {
  entry: InboxEntry;
  approvals: ApprovalInbox | undefined;
  items: readonly CheckInItem[] | undefined;
  answering: Answering;
  /** Hide an item the Inbox's way, with Undo. */
  onDismissItem?: () => void;
  /** Later, or Bring back from it, where the entry stands for a request. */
  later?: { saved: boolean; onPress: () => void };
}) {
  const holder = holderOf(entry);
  const said = {
    title: entry.title,
    detail: entry.detail,
    conversationId: entry.conversationId,
    bots: entry.bots,
  };
  const card = (() => {
    if (entry.pausedRun && entry.state === "needs_you")
      return (
        <PausedCard
          said={said}
          paused={entry.pausedRun}
          answering={answering}
          showTitle={false}
        />
      );
    if (entry.kind === "approval") {
      const request = approvals?.requests?.find(
        (one) => one.id === entry.sourceId,
      );
      if (request)
        return (
          <ApprovalCard
            request={request}
            botName={holder?.name}
            answering={answering}
            showTitle={false}
          />
        );
    }
    if (entry.kind === "question") {
      const question = approvals?.questions.find(
        (one) => one.id === entry.sourceId,
      );
      if (question)
        return (
          <QuestionCard
            question={question}
            botName={holder?.name}
            answering={answering}
            showTitle={false}
          />
        );
    }
    if (entry.kind === "item") {
      const item = items?.find((one) => one.id === entry.sourceId);
      if (item) return <ItemReview item={item} onHide={onDismissItem} />;
    }
    if (entry.kind === "task" && entry.conversationId) {
      const conversationId = entry.conversationId;
      return (
        <>
          {entry.detail ? (
            <Text tone="muted" className="text-sm leading-5">
              {entry.detail}
            </Text>
          ) : null}
          <Button
            size="sm"
            variant="secondary"
            className="mt-2 self-start"
            onPress={() => openConversation(conversationId, holder?.id)}
          >
            Open
          </Button>
        </>
      );
    }
    return <ListedCard said={said} showTitle={false} />;
  })();
  return (
    <View className="gap-1.5">
      {card}
      {entry.looksDone ? (
        <Text variant="caption" tone="muted">
          {holder?.name ?? "Its Bot"} thinks this is done.
        </Text>
      ) : null}
      {later ? (
        <Button
          size="sm"
          variant="ghost"
          className="self-start"
          onPress={later.onPress}
        >
          {later.saved ? "Bring back" : INBOX_WORDS.later}
        </Button>
      ) : null}
    </View>
  );
}
