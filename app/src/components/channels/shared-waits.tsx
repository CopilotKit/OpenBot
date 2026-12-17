import { approvalPhrase } from "@openbot/shared/tool-name";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  CommandPreview,
  commandOf,
} from "@/components/approvals/action-details";
import { DecisionCard } from "@/components/decisions/decision-card";
import { useAppTitleOf } from "@/lib/apps/app-titles";
import {
  decideSharedApprovalMutationOptions,
  type GroupBot,
  type GroupPerson,
  type SharedWait,
} from "@/lib/groups";

/**
 * What a shared conversation's Bots are waiting for, above the message box.
 *
 * ONLY THE PERSON WHO ASKED ANSWERS. As in Claude in Slack and Microsoft Teams, a Bot's question or
 * approval goes to the person whose turn it was working on. They get the same approval card a
 * conversation with one Bot draws (and their question waits in the composer's drawer, drawn by the
 * transcript). Everyone else sees one quiet line saying which Bot is waiting on whom, with nothing
 * to press: the server refuses them anyway (CONVERSATION_ONLY_ASKER).
 */
export function SharedWaits({
  channelId,
  waits,
  bots,
  people,
  meId,
}: {
  channelId: string;
  waits: readonly SharedWait[];
  bots: readonly GroupBot[];
  people: readonly GroupPerson[];
  meId: string | undefined;
}) {
  const names = new Map(bots.map((bot) => [bot.id, bot.name]));
  const personName = (userId: string) => {
    const person = people.find((one) => one.userId === userId);
    return person ? (person.name ?? person.email) : "someone who left";
  };
  const mine = waits.filter(
    (wait) => wait.askedFor === meId && wait.kind === "approval",
  );
  const others = waits.filter(
    (wait) =>
      wait.askedFor !== meId &&
      (wait.kind === "approval" || wait.kind === "question"),
  );
  if (mine.length === 0 && others.length === 0) return null;
  return (
    <div className="flex flex-col gap-2" data-slot="shared-waits">
      {mine.map((wait) => (
        <MyApproval
          botName={names.get(wait.botId) ?? "A Bot"}
          channelId={channelId}
          key={wait.approval?.id ?? wait.messageId}
          wait={wait}
        />
      ))}
      {others.map((wait) => (
        <p
          className="text-muted-foreground text-xs"
          data-slot="waiting-on"
          key={wait.question?.id ?? wait.approval?.id ?? wait.messageId}
          role="status"
        >
          <span className="font-medium text-foreground">
            {names.get(wait.botId) ?? "A Bot"}
          </span>{" "}
          is waiting on {personName(wait.askedFor)}
          {wait.kind === "approval" ? " to approve something." : " to answer."}
        </p>
      ))}
    </div>
  );
}

/** The approval card for the person who asked: allow once, or don't. */
function MyApproval({
  channelId,
  botName,
  wait,
}: {
  channelId: string;
  botName: string;
  wait: SharedWait;
}) {
  const queryClient = useQueryClient();
  const decide = useMutation(
    decideSharedApprovalMutationOptions(queryClient, channelId),
  );
  // A heading with no subject names whose computer a command runs on (approvalPhrase).
  const whose = botName || "the Bot";
  const titleOf = useAppTitleOf((lookup) =>
    wait.approval
      ? approvalPhrase(
          wait.approval.action,
          whose,
          lookup,
          wait.approval.interrupt,
        )
      : "",
  );
  const approval = wait.approval;
  if (!approval) return null;
  // A Bot's own pause is titled by what it said, never by its `interrupt/<reason>` (`pausePhrase`).
  const title = approvalPhrase(
    approval.action,
    whose,
    titleOf,
    approval.interrupt,
  );
  const command = commandOf(approval.action);
  return (
    <section aria-label="Waiting for your approval">
      <DecisionCard
        caption={`${botName} asks before it does this. A shared conversation offers no standing answer.`}
        error={decide.error}
        onSubmit={(value) =>
          decide.mutate({
            approvalId: approval.id,
            decision: value === "allow" ? "allow" : "deny",
          })
        }
        options={[
          { value: "allow", label: "Allow once" },
          { value: "deny", label: "Don't allow" },
        ]}
        submitting={decide.isPending}
        title={title.charAt(0).toUpperCase() + title.slice(1)}
      >
        {command ? <CommandPreview command={command} /> : null}
      </DecisionCard>
    </section>
  );
}
