import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { IconMessageOff } from "@/components/icons";
import { FrameState } from "@/components/layout/frame-state";
import { buttonVariants } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { ClientError } from "@/lib/client";
import { useRedesign } from "@/lib/deployment/queries";
import { embedConfig } from "@/lib/embed/config";
import { HeldNotice, isHeld } from "@/lib/load-failure";
import {
  type ConversationElsewhere,
  findConversationOrganization,
} from "@/lib/organizations/link-organization";
import { cn } from "@/lib/utils";

/**
 * What a conversation's address came to when the organization the person works in answered it is
 * not there (404):
 *
 * - `looking`: their other organizations are being asked for it, or the app is changing over to the
 *   one that has it. Nothing is drawn meanwhile, as while the conversation itself loads.
 * - `gone`: none of theirs has it. The page says so, plainly, with the way home.
 * - `unknown`: looking couldn't finish (their organizations couldn't be read, or the switch was
 *   refused). The page says what it always said for a conversation it can't find.
 *
 * - held: looking was refused by OpenBot holding off (busy). The page says so calmly, with Try again
 *   ({@link ConversationHeld}), never that it was deleted.
 *
 * Undefined for any other answer, which the page says as it always did.
 */
export type ConversationNotHere =
  | "looking"
  | "gone"
  | "unknown"
  | { held: unknown; tryAgain: () => void };

const GONE_TITLE = "This conversation was deleted";
const GONE_SAID = "It isn't in any of your organizations any more.";

/**
 * Looks for a conversation the person's organization doesn't have in their other organizations, and
 * works in the one that has it (`findConversationOrganization`). Asked once per address and
 * organization; an embedded OpenBot works in the one organization its host named, so it never looks.
 */
export function useConversationElsewhere(
  channelId: string,
  error: unknown,
): ConversationNotHere | undefined {
  const notHere = error instanceof ClientError && error.status === 404;
  const embedded = embedConfig() !== undefined;
  const looked = useQuery<ConversationElsewhere>({
    // Its own root, so nothing that reads the conversations again asks every organization again.
    queryKey: ["conversation-elsewhere", channelId],
    queryFn: ({ client }) => findConversationOrganization(client, channelId),
    enabled: notHere && !embedded,
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
  });
  if (!notHere) return undefined;
  if (embedded) return "gone";
  /*
   * OpenBot holding off (busy, or a hold that says when to ask again) is no answer: said calmly, with
   * Try again. Its retries are off, so it is never asked again by itself, and was left drawing nothing.
   */
  if (looked.isError && isHeld(looked.error))
    return { held: looked.error, tryAgain: () => void looked.refetch() };
  if (looked.isError) return "unknown";
  return looked.data === "nowhere" ? "gone" : "looking";
}

/** Whether looking was held off (`useConversationElsewhere`): said by {@link ConversationHeld}. */
export function heldLooking(
  notHere: ConversationNotHere | undefined,
): notHere is { held: unknown; tryAgain: () => void } {
  return typeof notHere === "object";
}

/**
 * A conversation not found where the person works, looked for in their other organizations while
 * OpenBot held off: the shared calm hold, with Try again (lib/load-failure.tsx, `HeldNotice`), in
 * place of the conversation.
 */
export function ConversationHeld({
  notHere,
}: {
  notHere: { held: unknown; tryAgain: () => void };
}) {
  return (
    <HeldNotice
      className="p-8"
      error={notHere.held}
      onTryAgain={notHere.tryAgain}
    />
  );
}

/**
 * A conversation that isn't in any of the person's organizations: the app's empty state, calm, with
 * the way home, in place of the conversation and its composer. ChatGPT opens a deleted
 * conversation's link on a plain "Conversation not found" page the same way.
 *
 * In the new design it is the frame's unavailable state (`FrameState`), in place of the whole
 * conversation page: the same words, Back to where the person came from, or Home.
 */
export function ConversationGone() {
  const redesign = useRedesign();
  if (redesign)
    return (
      <FrameState
        said={GONE_SAID}
        slot="conversation-gone"
        state="unavailable"
        title={GONE_TITLE}
      />
    );
  return (
    <Empty className="gap-3 p-6" data-slot="conversation-gone" role="status">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <IconMessageOff />
        </EmptyMedia>
        <EmptyTitle>
          <h2>{GONE_TITLE}</h2>
        </EmptyTitle>
        <EmptyDescription>{GONE_SAID}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {/* A link that looks like a button: it goes somewhere, so it is a link to assistive technology too. */}
        <Link
          className={cn(buttonVariants({ size: "sm", variant: "outline" }))}
          to="/"
        >
          Go home
        </Link>
      </EmptyContent>
    </Empty>
  );
}
