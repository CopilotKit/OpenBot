import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { ChannelAvatar } from "@/components/channels/avatar";
import {
  useConversationWaiting,
  useNeedsYouKnown,
} from "@/components/chief-of-staff/needs-you-count";
import { IconCompass, IconInbox } from "@/components/icons";
import { SidebarGroup, SidebarMenuItem } from "@/components/ui/sidebar";
import { chiefOfStaffQueryOptions } from "@/lib/chief-of-staff/queries";
import { toggleNeedsYou, useNeedsYouOpen } from "@/lib/needs-you-panel";
import type { ConversationView } from "@/lib/settings/conversation-view";
import { needsYouSaid } from "@/lib/tasks-list/groups";
import { cn } from "@/lib/utils";
import { NeedsYouCount } from "../bot-profile/attention";

/** A fixed row's look, the roster's own (`Channel`), so the two read as the top of one list. */
function rowClass(compact: boolean, current: boolean) {
  return cn(
    "flex w-full flex-row items-center gap-2 rounded-lg px-2.5 text-left",
    compact ? "py-1.5" : "py-2",
    current
      ? "bg-sidebar-accent text-sidebar-accent-foreground"
      : "hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
  );
}

/**
 * THE TOP OF CONVERSATIONS: two fixed rows over the roster, as OpenMausBot keeps its Inbox and its
 * MausBot apart.
 *
 * - NEEDS YOU: what waits on the person from every Bot, with the one count OpenBot's sidebar shows
 *   (`useNeedsYouKnown`). It opens the panel beside the page (`NeedsYouPanel`), never a page, so
 *   what the person was reading stays.
 * - CHIEF OF STAFF: its conversation, a conversation like any other, with its Bot's orb. No count:
 *   what it raised is under Needs you, with every other Bot's.
 *
 * Neither moves as conversations come and go, and neither has a menu to pin, rename or delete.
 *
 * Apart, not one pair: Needs you sits under the search as a tool of the panel, and the Chief of Staff
 * a gap below it, as the first of the conversations. Side by side they read as two of a kind.
 *
 * Their fills are every sidebar row's: `bg-sidebar-accent`, the same on hover as while it is where the
 * person is (Needs you while its sheet is open), as shadcn's sidebar buttons draw both.
 */
export function ChiefOfStaffRows({ view }: { view: ConversationView }) {
  const compact = view === "compact";
  return (
    <>
      <SidebarGroup className="pt-0 pb-0">
        <SidebarMenuItem>
          <NeedsYouRow compact={compact} />
        </SidebarMenuItem>
      </SidebarGroup>
      <SidebarGroup className="pt-3 pb-0">
        <SidebarMenuItem>
          <ChiefOfStaffRow compact={compact} />
        </SidebarMenuItem>
      </SidebarGroup>
    </>
  );
}

function NeedsYouRow({ compact }: { compact: boolean }) {
  const count = useNeedsYouKnown();
  const open = useNeedsYouOpen();
  const waiting = count !== null && count > 0;
  const size = compact ? 20 : 32;
  return (
    <button
      aria-label={waiting ? `Needs you: ${needsYouSaid(count)}` : "Needs you"}
      aria-pressed={open}
      // Open, it is where the person is: its sheet covers the page.
      className={rowClass(compact, open)}
      data-needs-you-row=""
      onClick={toggleNeedsYou}
      type="button"
    >
      <span
        aria-hidden="true"
        className="grid shrink-0 place-items-center rounded-full bg-muted text-muted-foreground [&_svg]:size-4"
        style={{ width: size, height: size }}
      >
        <IconInbox />
      </span>
      <span
        className={cn(
          "min-w-0 flex-1 truncate text-sm leading-5 tracking-[-1%]",
          waiting ? "font-semibold" : "font-normal",
        )}
      >
        Needs you
      </span>
      {waiting ? (
        <NeedsYouCount
          // Quieter than the strip's black dot: the bold name already says something waits.
          className="ml-0 shrink-0 bg-foreground/10 text-foreground"
          count={count}
          data-needs-you-badge=""
          label={needsYouSaid(count)}
        />
      ) : null}
    </button>
  );
}

function ChiefOfStaffRow({ compact }: { compact: boolean }) {
  const chief = useQuery({
    ...chiefOfStaffQueryOptions(),
    select: (answer) => answer.chiefOfStaff,
  }).data;
  // Its lists and settings are its own pages too: the row stays lit on All tasks, Made and Settings.
  const onItsPages = useRouterState({
    select: (state) => state.location.pathname.startsWith("/chief-of-staff/"),
  });
  // What its own conversation waits on the person for, marked as any conversation's row is (`Channel`).
  const waiting = useConversationWaiting(chief?.conversationId ?? "");
  const size = compact ? 20 : 32;
  return (
    <Link
      activeProps={{
        className: "bg-sidebar-accent text-sidebar-accent-foreground",
      }}
      className={rowClass(compact, onItsPages)}
      data-chief-of-staff-row=""
      // Its conversation's own page, once known; until then the address that leads there.
      {...(chief
        ? {
            to: "/channel/$channelId",
            params: { channelId: chief.conversationId },
          }
        : { to: "/chief-of-staff" })}
    >
      <span aria-hidden="true" className="shrink-0">
        {chief ? (
          <ChannelAvatar participantIds={[chief.botId]} size={size} />
        ) : (
          <span
            className="grid place-items-center rounded-full bg-muted text-muted-foreground [&_svg]:size-4"
            style={{ width: size, height: size }}
          >
            <IconCompass />
          </span>
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          className={cn(
            "truncate text-sm leading-5 tracking-[-1%]",
            waiting && "font-semibold",
          )}
        >
          Chief of Staff
        </span>
        {waiting ? (
          <span
            className="truncate text-warning text-xs"
            data-slot="conversation-waiting"
            title={waiting}
          >
            {waiting}
          </span>
        ) : null}
      </span>
      {waiting ? (
        <span
          aria-hidden="true"
          className="size-2 shrink-0 rounded-full bg-warning"
          data-slot="waiting-dot"
        />
      ) : null}
    </Link>
  );
}
