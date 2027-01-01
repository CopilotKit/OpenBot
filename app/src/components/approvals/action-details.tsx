import {
  actionSummary,
  approvalDetails,
  approvalItemOf,
} from "@openbot/shared/tool-name";
import { withoutPictureNames } from "@/components/approvals/approval-pictures";
import { ShareText } from "@/components/approvals/share-details";
import type { ApprovalRequest } from "@/lib/approvals";

/**
 * The command a computer's action would run, on the Bot's own computer or in a folder on the
 * person's: null for any other action.
 */
export function commandOf(action: {
  toolRef: string;
  args?: unknown;
}): string | null {
  if (!/^(computer_|host[/_])/.test(action.toolRef)) return null;
  const command =
    action.args && typeof action.args === "object"
      ? (action.args as { command?: unknown }).command
      : undefined;
  return typeof command === "string" && command.trim() ? command : null;
}

/**
 * The command itself, whole, on the card that asks about it: what will happen, as Claude Code's
 * permission prompt shows the command above "Do you want to proceed?" (code.claude.com/docs/en/
 * permissions, read 16 Dec 2026). FOUND IN DOGFOODING (16 Dec 2026): a "Run a command" card showed
 * only a reason written for a model, and the command it asked about was nowhere on it.
 */
export function CommandPreview({ command }: { command: string }) {
  return (
    <figure aria-label="Command">
      <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 font-mono text-foreground text-xs">
        <code>{command}</code>
      </pre>
    </figure>
  );
}

/**
 * What an app's action would do, on its approval card: where it goes, what it is called, and the
 * words it writes, as the person will read them where they land.
 *
 * FOUND IN THE PARITY RUNS (PX-33, PX-44): a "Send message on Slack" card showed no channel and no
 * text, so the person approved a post they could not see. Every app's action now says where and what,
 * read from the names of its arguments (`actionSummary`), so an app nobody has seen before reads the
 * same way. Nothing is shown as JSON.
 *
 * AND WHAT AN ID NAMES (found on staging, 12 Dec 2026): a "Send draft on Gmail" card showed only the
 * draft's id, and the person opened Gmail to see who it went to. Where the action names something by
 * its id, the server describes it as the app does (`item`, from `approvalItemOf`): who it goes to, its
 * subject or name, when it is, and a preview. Those come first, read by the same names; the
 * arguments, the id among them, follow.
 */
export function ActionDetails({
  args,
  item,
  pictures,
}: {
  args: unknown;
  item?: Record<string, unknown>;
  /** The screenshots it sends, drawn beside this (`ApprovalPictures`). */
  pictures?: ApprovalRequest["action"]["pictures"];
}) {
  const described = actionSummary(item);
  const called = actionSummary(args);
  const lines = withoutPictureNames(
    [
      ...described.where,
      ...described.title,
      ...described.rest,
      ...called.where,
      ...called.title,
      ...called.rest,
    ],
    pictures,
  ).filter(
    // A row the item and the arguments both give (a subject) is shown once, as the app has it.
    (line, index, all) =>
      all.findIndex((other) => other.label === line.label) === index,
  );
  const message = called.message ?? described.message;
  if (lines.length === 0 && !message) return null;
  return (
    <div className="space-y-2" data-slot="action-details">
      {lines.length > 0 ? (
        <div className="rounded-md border border-border bg-muted/40 px-2.5 py-2">
          <DetailRows lines={lines} />
        </div>
      ) : null}
      {message ? (
        <ShareText
          label={called.message ? undefined : "Preview"}
          text={message}
        />
      ) : null}
    </div>
  );
}

/** Labelled rows of a card's details, a label column beside each value, stacking in a narrow column. */
export function DetailRows({
  lines,
}: {
  lines: readonly { label: string; value: string }[];
}) {
  if (lines.length === 0) return null;
  return (
    <dl className="grid gap-1 text-sm">
      {lines.map((line) => (
        <div className="flex min-w-0 gap-3" key={line.label}>
          <dt className="w-24 shrink-0 text-muted-foreground">{line.label}</dt>
          <dd className="min-w-0 flex-1 whitespace-pre-line break-words">
            {line.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * What a share's card says about the thing it changes, above the text: which message an edit
 * replaces, by its first line (`item`, from the server). FOUND IN CANDIDATE 3 ON STAGING (PX-36): a
 * Slack edit's card showed its raw fields ("channel: … / ts: … / markdown text: …") and no word of
 * which message it changes.
 */
export function ShareItem({ target }: { target: unknown }) {
  return <DetailRows lines={approvalDetails(approvalItemOf(target))} />;
}
