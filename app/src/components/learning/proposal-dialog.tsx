import type {
  LearningEvidence,
  LearningProposalDetail,
} from "@openbot/shared/learning";
import {
  type QueryKey,
  type UseQueryOptions,
  useQuery,
} from "@tanstack/react-query";
import { SkillFiles } from "@/components/learning/skill-files";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  proposalReason,
  proposalState,
  skillTitle,
} from "@/lib/learning/display";
import { failureSaid } from "@/lib/load-failure";
import {
  BotMarkdown,
  markdownComponents,
  markdownPlugins,
  replyRemarkPlugins,
} from "@/lib/markdown";

/**
 * A Bot's words quoted in a box: the dialog's text size, headings no larger than the text, and the
 * spacing of a quote, as `SkillFiles` sets a SKILL.md in the same dialog.
 */
const QUOTED_MARKDOWN =
  "min-w-0 break-words text-sm [&_h1]:text-sm [&_h2]:text-sm [&_h3]:text-sm [&_li]:my-0 [&_ol]:my-1 [&_p]:my-1 [&_ul]:my-1 [&_[data-streamdown=table-wrapper]]:my-2 [&>*:first-child]:mt-0 [&>*:last-child]:mb-0";

/** What one Insight was learned from: the messages a conversation was cited for, or a recording. */
function EvidenceList({ evidence }: { evidence: LearningEvidence[] | null }) {
  if (evidence === null)
    return (
      <p className="text-muted-foreground text-sm">
        Couldn't load the evidence for this.
      </p>
    );
  return (
    <ul className="grid min-w-0 gap-3">
      {evidence.map((entry) => (
        <li
          className="grid min-w-0 gap-1.5 rounded-md bg-muted p-3 text-sm"
          key={`${entry.kind}:${entry.id}`}
        >
          {entry.kind === "conversation" ? (
            <>
              <p className="font-medium">
                {entry.title ?? "A conversation"}
                {entry.available ? "" : " (no longer available)"}
              </p>
              {entry.messages.map((message) =>
                message.role === "assistant" ? (
                  /*
                   * A Bot's words are markdown, drawn as the conversation draws them (`BotMarkdown`,
                   * with a line ending kept as a line break), at the dialog's size: a table scrolls
                   * inside the quote, never past it.
                   */
                  <div className="grid min-w-0 gap-1" key={message.id}>
                    <span className="text-muted-foreground">Bot:</span>
                    <BotMarkdown
                      className={QUOTED_MARKDOWN}
                      components={markdownComponents}
                      controls={false}
                      mode="static"
                      plugins={markdownPlugins}
                      remarkPlugins={replyRemarkPlugins}
                    >
                      {message.content}
                    </BotMarkdown>
                  </div>
                ) : (
                  <p className="text-pretty" key={message.id}>
                    <span className="text-muted-foreground">
                      {message.role === "user" ? "Person: " : "Tool: "}
                    </span>
                    {message.content}
                  </p>
                ),
              )}
            </>
          ) : (
            <>
              <p className="font-medium">
                {entry.title ?? "A recording"}
                {entry.available ? "" : " (no longer available)"}
              </p>
              <p className="text-pretty">
                {entry.events.join(", ") ||
                  `${entry.eventCount} ${entry.eventCount === 1 ? "step" : "steps"}`}
              </p>
            </>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * What is said of a proposal that is approved while its skill isn't written yet (`proposalState`
 * `approved`): never "Published", which it isn't.
 *
 * PLACEHOLDER WORDS. These are strings the app already shows ("Approved" is the approval cards'
 * badge). The wording for this state is still to be decided; it drops in here, for the row and the
 * dialog at once.
 */
export const APPROVED_NOT_WRITTEN = {
  row: "Approved",
  note: "Approved",
} as const;

/**
 * What the dialog says once a proposal is decided. Nothing while it waits, and nothing for a status a
 * newer server sends that this app doesn't know. "Published" only once the server names the skill it
 * published (`proposalState`).
 */
export function decidedNote(
  decided: { status: string; publishedSkillId?: string | null },
  removal: boolean,
  publishedNote: string,
): string | null {
  if (decided.status === "approved" && removal)
    return "Removed. Bots stop using it from their next conversation.";
  if (decided.status === "rejected")
    return removal
      ? "Rejected. The skill stays."
      : "Rejected. It won't be published.";
  const state = proposalState(decided);
  if (state === "published") return publishedNote;
  if (state === "approved") return APPROVED_NOT_WRITTEN.note;
  return null;
}

/**
 * One proposed skill: the SKILL.md it publishes, why, and the evidence. With
 * `onDecide` it carries Approve and Reject while the proposal is pending review;
 * without it the dialog is read-only.
 */
export function ProposalDialog<TKey extends QueryKey>({
  load,
  onDecide,
  deciding,
  decided,
  error,
  publishedNote = "Published. Bots on this container use it from their next conversation.",
  onClose,
}: {
  load: UseQueryOptions<
    LearningProposalDetail,
    Error,
    LearningProposalDetail,
    TKey
  >;
  onDecide?: (decision: "approve" | "reject") => void;
  deciding: boolean;
  /** Where the decision left it, as the server answered it: its status and the skill it published. */
  decided?: { status: string; publishedSkillId?: string | null };
  error?: Error | null;
  /** What the dialog says once the skill is published; the default is written for Admin. */
  publishedNote?: string;
  onClose: () => void;
}) {
  const detail = useQuery(load);
  const proposal = detail.data;
  // The decision's answer, until the proposal is read again; then the proposal as read.
  const outcome = decided ?? proposal;
  const status = outcome?.status;
  const removal = proposal?.operation === "remove";
  const note = outcome ? decidedNote(outcome, removal, publishedNote) : null;
  // Left out where Learning's reason only names the insights shown under Learned from.
  const reason = proposal ? proposalReason(proposal.reason) : null;
  return (
    <Dialog onOpenChange={(next) => (next ? undefined : onClose())} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {proposal
              ? skillTitle(proposal.title, proposal.description)
              : "Proposed skill"}
          </DialogTitle>
          {proposal && (
            <DialogDescription>{proposal.description}</DialogDescription>
          )}
        </DialogHeader>
        <DialogBody className="mt-4 gap-5 overflow-y-auto">
          {detail.isPending ? null : detail.error ? (
            <p role="alert" className="text-destructive text-sm">
              {failureSaid(detail.error)}
            </p>
          ) : (
            <>
              {reason ? (
                <section className="grid gap-1.5">
                  <h3 className="font-medium text-sm">Why</h3>
                  <p className="text-pretty text-sm">{reason}</p>
                </section>
              ) : null}
              {proposal && (
                <SkillFiles
                  files={proposal.files.map((file) => ({
                    path: file.path,
                    text: file.content,
                  }))}
                />
              )}
              {proposal && proposal.insights.length > 0 && (
                <section className="grid min-w-0 gap-3">
                  <h3 className="font-medium text-sm">Learned from</h3>
                  {proposal.insights.map((insight) => (
                    <div className="grid min-w-0 gap-2" key={insight.id}>
                      <p className="text-pretty text-sm">{insight.statement}</p>
                      <EvidenceList evidence={insight.evidence} />
                    </div>
                  ))}
                </section>
              )}
            </>
          )}
          {error && (
            <p role="alert" className="text-destructive text-sm">
              {failureSaid(error)}
            </p>
          )}
        </DialogBody>
        <DialogFooter className="mt-4">
          {onDecide && status === "pending_review" ? (
            <>
              <Button
                disabled={deciding}
                onClick={() => onDecide("reject")}
                size="sm"
                type="button"
                variant="outline"
              >
                Reject
              </Button>
              <Button
                disabled={deciding}
                onClick={() => onDecide("approve")}
                size="sm"
                type="button"
              >
                {deciding
                  ? "Saving…"
                  : removal
                    ? "Approve removal"
                    : "Approve and publish"}
              </Button>
            </>
          ) : (
            <>
              {note && (
                <span
                  className="mr-auto text-muted-foreground text-sm"
                  role="status"
                >
                  {note}
                </span>
              )}
              <Button onClick={onClose} size="sm" type="button">
                Done
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
