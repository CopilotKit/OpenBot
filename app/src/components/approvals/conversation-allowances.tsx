import { type AppTitleOf, approvalPhrase } from "@openbot/shared/tool-name";
import { useMutation, useQuery } from "@tanstack/react-query";
import { IconCircleCheck, IconX } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { useAppTitleOf } from "@/lib/apps/app-titles";
import {
  type ActionKind,
  type ConversationGrant,
  conversationGrantsOptions,
  revokeConversationGrantMutationOptions,
} from "@/lib/approvals";
import { useHiddenAllowances } from "@/lib/hidden-allowances";
import { failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";

/** A kind of action, as the start of a sentence about where it is allowed. */
const KIND_WORDS: Record<ActionKind, string> = {
  deleting: "Deleting",
  sending: "Sending to other people",
  sharing: "Sharing",
  publishing: "Posting",
  payments: "Paying",
  credentials: "Changing sign-in details",
  security_settings: "Changing security settings",
};

/** The conversation allow a link card's "Allow all for this website" keeps, scoped to the website. */
const LINK_SITES = "links/*";

/**
 * What a conversation answer allows, as its line says it. An app's tool by its name, "Send message
 * on Slack". A step on a website covers that kind of step there, whichever button it presses, so it
 * says the kind: "Sending to other people on chat.example.com". A plain "Click on …" would read as
 * every click.
 */
function allowedWords(grant: ConversationGrant, titleOf: AppTitleOf): string {
  // A link's website, allowed with "Allow all for this website": its links, not every website's.
  if (grant.toolRef === LINK_SITES) return `Opening links on ${grant.scope}`;
  if (grant.toolRef.startsWith("computer_") && grant.kind)
    return `${KIND_WORDS[grant.kind]} on ${grant.scope}`;
  const phrase = approvalPhrase(grant, undefined, titleOf);
  return phrase.charAt(0).toUpperCase() + phrase.slice(1);
}

/** What the one quiet line says for the lines the person hid. Short enough for a phone. */
function hiddenWords(count: number, othersShown: boolean): string {
  const more = othersShown ? "more " : "";
  return count === 1
    ? `1 ${more}action is allowed here.`
    : `${count} ${more}actions are allowed here.`;
}

/**
 * What the person allowed for this conversation, above its composer: one line per action, each with
 * Turn off and an X. Read from the same inbox the approval cards are, so a card answered with "Allow
 * for this conversation" shows its line here as soon as the inbox is read again.
 *
 * Turned off, the next such action in this conversation asks again. Hidden with the X, it stays
 * allowed and only its line goes, in this browser (`useHiddenAllowances`). Nothing else lists what
 * a conversation allows, so the hidden ones fold into one quiet line with Show, which brings their
 * lines back to turn off. Nothing at all when nothing is allowed here.
 */
export function ConversationAllowances({ threadId }: { threadId: string }) {
  const inbox = useQuery(conversationGrantsOptions(threadId));
  const revoke = useMutation(
    revokeConversationGrantMutationOptions(queryClient),
  );
  const grants = (inbox.data ?? []).filter(
    (grant) => grant.threadId === threadId,
  );
  const { hidden, hide, show } = useHiddenAllowances(
    grants.map((grant) => grant.id),
  );
  const titleOf = useAppTitleOf((lookup) =>
    grants.map((grant) => allowedWords(grant, lookup)),
  );
  if (grants.length === 0) return null;
  const shown = grants.filter((grant) => !hidden.has(grant.id));
  return (
    <section
      aria-label="Allowed in this conversation"
      className="flex flex-col gap-1 pb-2"
    >
      {shown.map((grant) => {
        const action = allowedWords(grant, titleOf);
        return (
          <div
            className="flex min-w-0 items-center gap-2 rounded-lg border bg-muted/40 py-1 pr-1 pl-2.5 text-sm"
            key={grant.id}
          >
            <IconCircleCheck
              aria-hidden
              className="size-4 shrink-0 text-muted-foreground"
            />
            <p className="min-w-0 flex-1 truncate text-muted-foreground">
              <span className="font-medium text-foreground">{action}</span> is
              allowed in this conversation.
            </p>
            <Button
              aria-label={`Turn off: ${action}`}
              className="shrink-0"
              disabled={revoke.isPending}
              onClick={() => revoke.mutate(grant.id)}
              size="xs"
              variant="ghost"
            >
              Turn off
            </Button>
            <Button
              aria-label={`Hide: ${action}`}
              className="shrink-0"
              onClick={() => hide(grant.id)}
              size="icon-xs"
              title="Hide. It stays allowed."
              variant="ghost"
            >
              <IconX />
            </Button>
          </div>
        );
      })}
      {hidden.size > 0 ? (
        // The way back to Turn off for a hidden line: one line for all of them, drawn as the lines
        // are but with no box, so it reads as quieter than they do.
        <div className="flex min-w-0 items-center gap-2 rounded-lg border border-transparent py-1 pr-1 pl-2.5 text-sm">
          <IconCircleCheck
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground"
          />
          <p className="min-w-0 flex-1 truncate text-muted-foreground">
            {hiddenWords(hidden.size, shown.length > 0)}
          </p>
          <Button
            aria-label={
              hidden.size === 1
                ? "Show the hidden action"
                : `Show the ${hidden.size} hidden actions`
            }
            className="shrink-0"
            onClick={() => show([...hidden])}
            size="xs"
            variant="ghost"
          >
            Show
          </Button>
        </div>
      ) : null}
      {revoke.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(revoke.error)}
        </p>
      ) : null}
    </section>
  );
}
