import { approvalWords } from "@openbot/shared/tool-name";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { ClientError } from "@/lib/client";
import {
  decideSharedApprovalMutationOptions,
  type GroupBot,
  type GroupPerson,
  respondSharedQuestionMutationOptions,
  type SharedWait,
  sharedWaitsQueryOptions,
} from "@/lib/groups";

/** An answer somebody else gave first: the card goes, and nothing else is said. */
const answeredFirst = (error: unknown) =>
  error instanceof ClientError && error.code === "CONVERSATION_WAIT_ANSWERED";

/**
 * What a shared conversation's Bots are waiting for, above the message box, for anyone in it to
 * answer: a question, or one held action to allow once or not. The first answer wins.
 */
export function SharedWaits({
  channelId,
  bots,
  live = false,
}: {
  channelId: string;
  bots: GroupBot[];
  people: GroupPerson[];
  live?: boolean;
}) {
  const waits = useQuery(sharedWaitsQueryOptions(channelId, live)).data ?? [];
  const names = new Map(bots.map((bot) => [bot.id, bot.name]));
  if (waits.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {waits.map((wait) => (
        <WaitCard
          channelId={channelId}
          botName={names.get(wait.botId) ?? "A Bot"}
          key={wait.question?.id ?? wait.approval?.id ?? wait.messageId}
          wait={wait}
        />
      ))}
    </div>
  );
}

function WaitCard({
  channelId,
  botName,
  wait,
}: {
  channelId: string;
  botName: string;
  wait: SharedWait;
}) {
  const queryClient = useQueryClient();
  const respond = useMutation(
    respondSharedQuestionMutationOptions(queryClient, channelId),
  );
  const decide = useMutation(
    decideSharedApprovalMutationOptions(queryClient, channelId),
  );
  const box = useRef<HTMLInputElement>(null);
  const field = useId();
  const send = () => {
    const response = box.current?.value.trim() ?? "";
    const id = wait.question?.id;
    if (!response || !id) return;
    respond.mutate({ questionId: id, response });
  };
  const failed = [respond.error, decide.error].find(
    (error) => error && !answeredFirst(error),
  );
  return (
    <Card>
      <CardContent className="flex flex-col gap-2">
        {wait.question ? (
          <form
            className="flex flex-col gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              send();
            }}
          >
            <label className="text-sm" htmlFor={field}>
              {botName} asks: {wait.question.question}
            </label>
            <div className="flex items-center gap-2">
              <Input aria-label="Your answer" id={field} ref={box} />
              <Button
                disabled={respond.isPending}
                onClick={send}
                size="sm"
                type="button"
              >
                Answer
              </Button>
            </div>
          </form>
        ) : wait.approval ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="min-w-0 flex-1 text-sm">
              {botName} wants to {approvalWords(wait.approval.action).action}
            </p>
            <Button
              disabled={decide.isPending}
              onClick={() => {
                const id = wait.approval?.id;
                if (id) decide.mutate({ approvalId: id, decision: "deny" });
              }}
              size="sm"
              variant="outline"
            >
              Don't allow
            </Button>
            <Button
              disabled={decide.isPending}
              onClick={() => {
                const id = wait.approval?.id;
                if (id) decide.mutate({ approvalId: id, decision: "allow" });
              }}
              size="sm"
            >
              Allow once
            </Button>
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground">
          Anyone in this conversation can answer.
        </p>
        {failed ? (
          <p className="text-sm text-destructive" role="alert">
            Couldn't send your answer. Try again.
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
