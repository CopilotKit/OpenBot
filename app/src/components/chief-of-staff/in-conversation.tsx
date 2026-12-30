import { WorkButton } from "@/components/licence/work-button";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { IconEye } from "@/components/icons";
import { chiefOfStaffQueryOptions } from "@/lib/chief-of-staff/queries";
import { ProactivityOffNotice } from "./off-notice";
import { useChiefOfStaff, useLookNow } from "./page-frame";

/**
 * THE CHIEF OF STAFF IS A CONVERSATION. Its page is its conversation's own page (`/channel/$id`), as
 * Grok Bot, Rakazo and OpenMausBot keep their main Bot a chat like any other; what makes it the
 * Chief of Staff's is drawn into that page from here, by its id, never its name: the links to every
 * task and to what it finished beside its name, Look now and its settings with the header's buttons,
 * and that proactivity is off, over the conversation, when it is.
 */
export function useIsChiefOfStaffConversation(channelId: string): boolean {
  return (
    useQuery({
      ...chiefOfStaffQueryOptions(),
      select: (answer) => answer.chiefOfStaff?.conversationId === channelId,
    }).data ?? false
  );
}

/** All tasks, Made and Settings, beside the conversation's name; gone when it is narrow. */
export function ChiefOfStaffLinks() {
  const link =
    "shrink-0 text-muted-foreground underline-offset-4 hover:text-foreground hover:underline";
  return (
    <nav
      aria-label="Chief of Staff lists"
      className="ml-2 flex min-w-0 items-center gap-1.5 text-sm @max-lg/conversation-header:hidden"
      data-chief-of-staff-links=""
    >
      <Link className={link} to="/chief-of-staff/tasks">
        All tasks
      </Link>
      <span aria-hidden="true" className="text-muted-foreground">
        ·
      </span>
      <Link className={link} to="/chief-of-staff/made">
        Made
      </Link>
      <span aria-hidden="true" className="text-muted-foreground">
        ·
      </span>
      <Link className={link} to="/chief-of-staff/settings">
        Settings
      </Link>
    </nav>
  );
}

/**
 * Look now, before the conversation's own buttons. Its settings are a link beside its name: the
 * header's gear is the Bot's panel, as on every conversation, and two gears said nothing.
 */
export function ChiefOfStaffActions() {
  const chief = useQuery(chiefOfStaffQueryOptions()).data?.chiefOfStaff;
  const look = useLookNow(chief);
  // Under way, or queued by a press and not ended yet: it reads as working until it ends.
  const running = look.looking;
  return (
    <WorkButton
      aria-busy={look.isPending || running}
      data-look-now
      disabled={!chief || look.isPending || running}
      onClick={() => look.press()}
      size="sm"
      variant="ghost"
    >
      <IconEye />
      <span className="@max-lg/conversation-header:sr-only">
        {look.isPending ? "Starting…" : running ? "Looking…" : "Look now"}
      </span>
    </WorkButton>
  );
}

/**
 * The top of its transcript, in place of the big orb and name every Bot's conversation opens on: the
 * Bot is named in the header. One quiet line on what lands here, and where what needs the person is.
 */
export function ChiefOfStaffIntro() {
  return (
    <p
      className="px-1 pb-6 text-muted-foreground text-sm"
      data-chief-of-staff-intro=""
    >
      Your morning brief lands here. What your Bots need from you is under Needs
      you, at the top of Conversations. Ask it anything.
    </p>
  );
}

/**
 * Over the conversation: that proactivity is off, when it is, and nothing else; what needs the person
 * is in its own panel (`NeedsYouPanel`), never in this conversation. Mounting it also runs a Chief of
 * Staff's first look, live in this conversation, the first time it is opened (`useChiefOfStaff`).
 */
export function ChiefOfStaffOverConversation() {
  const { off } = useChiefOfStaff();
  if (!off) return null;
  return (
    <div className="mx-auto w-full max-w-3xl px-4 pt-3">
      <ProactivityOffNotice off={off} />
    </div>
  );
}
