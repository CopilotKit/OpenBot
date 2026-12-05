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
 */
export function ActionDetails({ args }: { args: unknown }) {
  const { where, title, message, rest } = actionSummary(args);
  const lines = [...where, ...title, ...rest];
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
      {message ? <ShareText text={message} /> : null}
    </div>
  );
}
