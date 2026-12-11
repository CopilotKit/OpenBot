import { useQuery } from "@tanstack/react-query";
import { BotOrb } from "@/components/agents/bot-orb";
import { IconPointer } from "@/components/icons";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type {
  CommentAnchor,
  CommentAuthor,
} from "@/lib/artifacts/comments/queries";
import { cn } from "@/lib/utils";

/**
 * The small parts a comment thread is drawn from, shared by the panel and the chat cards: who wrote
 * a comment, and where on the artifact a thread points.
 */

/**
 * A comment's author: the person's picture or initials, or for a Bot's reply the Bot's orb, the same
 * sphere the sidebar draws it with. A Bot the viewer can't list is seeded by its id.
 */
export function CommentAuthorAvatar({
  author,
  size = "sm",
}: {
  author: CommentAuthor;
  /** `md` is a comment's own row, as the design draws it (32px); `sm` and `xs` the chat cards'. */
  size?: "md" | "sm" | "xs";
}) {
  const { data: bot } = useQuery({
    ...agentListQueryOptions(),
    enabled: author.kind === "bot" && Boolean(author.botId),
    select: (bots) => bots.find((one) => one.id === author.botId),
  });
  const pixels = size === "md" ? 32 : size === "sm" ? 24 : 20;
  if (author.kind === "bot" && author.botId)
    return (
      <BotOrb
        name={author.botName ?? bot?.name ?? "Bot"}
        seed={bot?.avatarSeed ?? author.botId}
        size={pixels}
      />
    );
  return (
    <PersonAvatar
      className={cn(
        size === "md" ? "size-8" : size === "sm" ? "size-6" : "size-5",
        "text-xs",
      )}
      person={{ name: author.name, email: "", image: author.image }}
    />
  );
}

/**
 * Where a thread points: the words it was left on, or the element of a page, with the version it was
 * left on when that is not the one on screen. A button when the viewer can take the person there.
 */
export function AnchorQuote({
  anchor,
  version,
  currentVersion,
  onSelect,
  className,
}: {
  anchor: CommentAnchor | null;
  version?: number;
  currentVersion?: number;
  onSelect?: (anchor: CommentAnchor) => void;
  className?: string;
}) {
  const older =
    version !== undefined &&
    currentVersion !== undefined &&
    version !== currentVersion;
  if (!anchor && !older) return null;
  const words =
    anchor?.kind === "element"
      ? anchor.label?.trim() || "An element on the page"
      : anchor?.exact?.trim();
  // Words left on are quoted, as the design draws them; an element of a page keeps its pointer.
  const body = (
    <>
      {anchor?.kind === "element" ? (
        <IconPointer
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-muted-foreground"
        />
      ) : null}
      {words ? (
        <span
          className={cn(
            "line-clamp-2 min-w-0 flex-1 text-muted-foreground text-sm",
            anchor?.kind !== "element" &&
              "before:content-['“'] after:content-['”']",
          )}
        >
          {words}
        </span>
      ) : (
        <span className="min-w-0 flex-1 text-muted-foreground text-sm">
          The whole artifact
        </span>
      )}
      {older ? (
        <span
          className="shrink-0 rounded-md bg-card px-1.5 font-medium text-muted-foreground text-xs"
          title={`Left on version ${version}`}
        >
          v{version}
        </span>
      ) : null}
    </>
  );
  // On the muted fill, as the design draws a quote; one that can be pressed darkens under the
  // pointer as a filled button does, by a twentieth of the text's color.
  const shape = cn(
    "flex w-full items-start gap-1.5 rounded-md bg-muted p-3 text-left",
    className,
  );
  return anchor && onSelect ? (
    <button
      className={cn(
        shape,
        "hover:bg-[color-mix(in_oklch,var(--muted),var(--foreground)_5%)]",
      )}
      onClick={() => onSelect(anchor)}
      type="button"
    >
      {body}
    </button>
  ) : (
    <div className={shape}>{body}</div>
  );
}
