import { LINK_ORGANIZATION_PARAM } from "@openbot/shared/bot-link";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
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
 * Undefined for any other answer, which the page says as it always did.
 */
export type ConversationNotHere = "looking" | "gone" | "unknown";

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
  /*
   * Another of theirs has it, and the switch's rule holds the switch (switch-guard.ts): that
   * organization is named in the address, as a link that names it is, so the frame says where the
   * conversation is and why it waits (`SwitchHeldPage`), with the way to go once it can.
   */
  const navigate = useNavigate();
  const held = typeof looked.data === "object" ? looked.data.held : undefined;
  useEffect(() => {
    if (held === undefined) return;
    void navigate({
      to: ".",
      search: (search: Record<string, unknown>) => ({
        ...search,
        [LINK_ORGANIZATION_PARAM]: held,
      }),
      replace: true,
      // The page already left; only the address changes, so the switch's guard has nothing to keep.
      ignoreBlocker: true,
    } as never);
  }, [held, navigate]);
  if (!notHere) return undefined;
  if (embedded) return "gone";
  if (looked.isError) return "unknown";
  return looked.data === "nowhere" ? "gone" : "looking";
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
