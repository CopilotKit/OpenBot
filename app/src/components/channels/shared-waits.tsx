import { personSaid, UNNAMED_BOT } from "@openbot/shared/conversation-names";
import { sharedChoices } from "@openbot/shared/standing-rule";
import { approvalPhrase } from "@openbot/shared/tool-name";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  CommandPreview,
  commandOf,
} from "@/components/approvals/action-details";
import { ApprovalPictures } from "@/components/approvals/approval-pictures";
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
  named,
  meId,
}: {
  channelId: string;
  waits: readonly SharedWait[];
  bots: readonly GroupBot[];
  people: readonly GroupPerson[];
  /** Everyone the transcript names, those who left included (`namedPeople`). */
  named?: ReadonlyMap<string, string>;
  meId: string | undefined;
}) {
  const names = new Map(bots.map((bot) => [bot.id, bot.name]));
  const personName = (userId: string) => {
    const person = people.find((one) => one.userId === userId);
    // Anyone gone from it is said by the one rule the transcript says them by (`personSaid`).
    return person
      ? (person.name ?? person.email)
      : personSaid(userId, { me: undefined, people: named ?? new Map() });
  };
  // A card only where the server takes an answer from this reader (`sharedChoices`).
  const answerable = (wait: SharedWait) =>
    wait.askedFor === meId &&
    wait.kind === "approval" &&
    wait.approval !== undefined &&
    sharedChoices(wait.approval).length > 0;
  const mine = waits.filter(answerable);
  const others = waits.filter(
    (wait) =>
      !answerable(wait) &&
      wait.askedFor !== meId &&
      (wait.kind === "approval" || wait.kind === "question"),
  );
  if (mine.length === 0 && others.length === 0) return null;
  return (
    <div className="flex flex-col gap-2" data-slot="shared-waits">
      {mine.map((wait) => (
        <MyApproval
          botName={names.get(wait.botId) ?? UNNAMED_BOT}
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
            {names.get(wait.botId) ?? UNNAMED_BOT}
          </span>{" "}
          is waiting on {personName(wait.askedFor)}
          {wait.kind === "approval" ? " to approve something." : " to answer."}
        </p>
      ))}
    </div>
  );
}

/** Each answer a shared conversation's card offers, as the conversation's decide takes it. */
const SHARED_OPTION = {
  allow_once: { value: "allow", label: "Allow once" },
  deny: { value: "deny", label: "Don't allow" },
} as const;

/** The approval card for the person who asked: allow once, or don't, as the server takes them. */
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
    wait.approval ? approvalPhrase(wait.approval.action, whose, lookup) : "",
  );
  const approval = wait.approval;
  if (!approval) return null;
  // Only what the server takes from this reader (`sharedChoices`): Don't allow alone for read only.
  const choices = sharedChoices(approval);
  const options = choices.map((choice) => ({ ...SHARED_OPTION[choice] }));
  const allows = choices.includes("allow_once");
  const title = approvalPhrase(approval.action, whose, titleOf);
  const command = commandOf(approval.action);
  return (
    <section aria-label="Waiting for your approval">
      <DecisionCard
        caption={
          allows
            ? `${botName} asks before it does this. A shared conversation offers no standing answer.`
            : `${botName} asks before it does this. You can read this conversation but not post in it, so you can stop this but not allow it.`
        }
        error={decide.error}
        onSubmit={(value) =>
          decide.mutate({
            approvalId: approval.id,
            decision: value === "allow" ? "allow" : "deny",
          })
        }
        options={options}
        submitting={decide.isPending}
        title={title.charAt(0).toUpperCase() + title.slice(1)}
      >
        {command ? (
          <CommandPreview command={command} />
        ) : approval.action.pictures?.length ? (
          <ApprovalPictures request={approval} />
        ) : null}
      </DecisionCard>
    </section>
  );
}
