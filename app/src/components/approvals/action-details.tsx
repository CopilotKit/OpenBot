import { actionSummary } from "@openbot/shared/tool-name";
import { ShareText } from "@/components/approvals/share-details";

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
}: {
  args: unknown;
  item?: Record<string, unknown>;
}) {
  const described = actionSummary(item);
  const called = actionSummary(args);
  const lines = [
    ...described.where,
    ...described.title,
    ...described.rest,
    ...called.where,
    ...called.title,
    ...called.rest,
  ].filter(
    // A row the item and the arguments both give (a subject) is shown once, as the app has it.
    (line, index, all) =>
      all.findIndex((other) => other.label === line.label) === index,
  );
  const message = called.message ?? described.message;
  if (lines.length === 0 && !message) return null;
  return (
    <div className="space-y-2" data-slot="action-details">
      {lines.length > 0 ? (
        <dl className="grid gap-1 text-sm">
          {lines.map((line) => (
            <div className="flex min-w-0 gap-3" key={line.label}>
              <dt className="w-24 shrink-0 text-muted-foreground">
                {line.label}
              </dt>
              <dd className="min-w-0 flex-1 whitespace-pre-line break-words">
                {line.value}
              </dd>
            </div>
          ))}
        </dl>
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
