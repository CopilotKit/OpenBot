import type { MessageItem } from "@openbot/shared/connector-results";
import { IconMessageCircle } from "@/components/icons";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import {
  CardRow,
  CardRows,
  ConnectorCardFrame,
  keyed,
  shortWhen,
} from "./parts";

/**
 * Chat messages as Slack and Teams list them: who said it, where and when, then what they said, with
 * the count of replies under a message that started a thread.
 */
export function MessagesCard({
  appId,
  appName,
  items,
  changed,
}: {
  appId: string;
  appName: string;
  items: readonly MessageItem[];
  changed: boolean;
}) {
  const channels = new Set(items.map((item) => item.channel).filter(Boolean));
  const [channel] = channels;
  const count = `${items.length} ${items.length === 1 ? "message" : "messages"}`;
  return (
    <ConnectorCardFrame
      appId={appId}
      appName={appName}
      changed={changed}
      title={channels.size === 1 && channel ? `#${channel} · ${count}` : count}
    >
      <CardRows>
        {keyed(items).map(([key, message]) => (
          <CardRow
            href={message.link}
            key={key}
            name={[message.author, message.text].filter(Boolean).join(": ")}
          >
            <Avatar className="mt-0.5" size="sm">
              <AvatarFallback>{initial(message.author)}</AvatarFallback>
            </Avatar>
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline gap-2">
                <span className="min-w-0 truncate text-sm font-medium">
                  {message.author ?? "Someone"}
                </span>
                <span className="shrink-0 truncate text-xs text-muted-foreground">
                  {[
                    channels.size > 1 && message.channel
                      ? `#${message.channel}`
                      : "",
                    shortWhen(message.at),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              <span className="line-clamp-3 whitespace-pre-line break-words text-sm">
                {message.text}
              </span>
              {message.replies ? (
                <span className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
                  <IconMessageCircle aria-hidden className="size-3.5" />
                  {message.replies === 1
                    ? "1 reply"
                    : `${message.replies} replies`}
                </span>
              ) : null}
            </span>
          </CardRow>
        ))}
      </CardRows>
    </ConnectorCardFrame>
  );
}

/** The first letter of a name, for its avatar, or nothing for a name that is an id. */
function initial(name: string | undefined): string {
  if (!name || /^[UW][A-Z0-9]{6,}$/.test(name)) return "";
  return name.trim().charAt(0).toUpperCase();
}
