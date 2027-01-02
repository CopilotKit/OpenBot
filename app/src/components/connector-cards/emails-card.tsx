import type { EmailItem } from "@openbot/shared/connector-results";
import { Badge } from "@/components/gallery/frame";
import {
  CardRow,
  CardRows,
  ConnectorCardFrame,
  keyed,
  shortWhen,
} from "./parts";

/**
 * Emails as a mail app's list draws them: who it is from and when, the subject, and the first words.
 * Unread is bold with a dot, as Gmail and Outlook mark it; a thread says how many messages it holds.
 */
export function EmailsCard({
  appId,
  appName,
  items,
  changed,
}: {
  appId: string;
  appName: string;
  items: readonly EmailItem[];
  changed: boolean;
}) {
  const unread = items.filter((item) => item.unread).length;
  return (
    <ConnectorCardFrame
      appId={appId}
      appName={appName}
      changed={changed}
      title={`${items.length} ${items.length === 1 ? "email" : "emails"}${
        unread ? ` · ${unread} unread` : ""
      }`}
    >
      <CardRows>
        {keyed(items).map(([key, email]) => (
          <CardRow
            href={email.link}
            key={key}
            name={[email.unread ? "Unread" : "", email.from, email.subject]
              .filter(Boolean)
              .join(", ")}
          >
            <span
              aria-hidden
              className={`mt-1.5 size-2 shrink-0 rounded-full ${
                email.unread ? "bg-primary" : "bg-transparent"
              }`}
            />
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline justify-between gap-2">
                <span
                  className={`truncate text-sm ${email.unread ? "font-semibold" : "font-medium"}`}
                >
                  {email.from ?? "Unknown sender"}
                </span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {shortWhen(email.at)}
                </span>
              </span>
              <span className="flex items-center gap-2">
                <span
                  className={`min-w-0 truncate text-sm ${email.unread ? "font-medium" : ""}`}
                >
                  {email.subject}
                </span>
                {email.messages && email.messages > 1 ? (
                  <Badge>{email.messages}</Badge>
                ) : null}
              </span>
              {email.snippet ? (
                <span className="line-clamp-1 text-xs text-muted-foreground">
                  {email.snippet}
                </span>
              ) : null}
            </span>
          </CardRow>
        ))}
      </CardRows>
    </ConnectorCardFrame>
  );
}
