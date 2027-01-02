import { jobHeld } from "@openbot/shared/job-standing";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useId } from "react";
import { RequestReceipt } from "@/components/channels/requests/request-receipt";
import {
  IconAlertTriangle,
  IconArrowUpRight,
  IconChevronDown,
  IconCircleCheck,
  IconDeviceDesktop,
  IconInbox,
  IconMessage,
  IconShieldCheck,
  IconX,
} from "@/components/icons";
import { PlaceLink } from "@/components/tasks-list/place-link";
import type {
  BotRequest,
  TaskListDay,
  TaskListEntry,
} from "@/lib/api/generated/model";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { finishAttributes } from "@/lib/finish";
import { pressedKey } from "@/lib/hotkeys/hotkeys";
import {
  type RowAction,
  rowAction,
  rowBot,
  rowNote,
  rowWhen,
} from "@/lib/inbox/model";
import { useRoutineSkips } from "@/lib/inbox/routine-skips";
import { skippedRunsWords } from "@/lib/planning/records";
import { handedOn, useRosterNames } from "@/lib/requests/asker";
import { entryPlace } from "@/lib/tasks-list/place";
import { InboxAnswer } from "./answer";
import { ActivityLink, handoffBot } from "./row-acts";
import { InboxRowLead } from "./row-lead";
import { usePhone } from "./use-phone";

/** What a phone's swipe row is handed: the row's own actions, kept here with their mutations. */
export type InboxSwipeActions = {
  /** The row's lasting identity, across renders of the list. */
  key: string;
  /** What the row is, for its actions' names ("Dismiss from review · …"). */
  title: string;
  /** The row's own button's word: Review, Answer or Open. */
  label: string;
  /** Open the row: Review or Answer in place, or go where it is worked on. */
  review: () => void;
  /** Take it off For review, where it can be (findings and questions). */
  dismiss?: () => void;
};

/** The design's marks: a tray for a finding, a shield for an approval, a bubble for a question. */
const MARKS: Record<RowAction["mark"], typeof IconInbox> = {
  approval: IconShieldCheck,
  question: IconMessage,
  task: IconCircleCheck,
  finding: IconInbox,
  computer: IconDeviceDesktop,
  alert: IconAlertTriangle,
  open: IconArrowUpRight,
};

/**
 * ONE ROW OF INBOX: its Bot's orb, what it is, and "Bot · when" under it; on the right what it takes
 * (Review, Answer, Open), and for a finding or a question in For review, dismiss. Review and Answer
 * open the row in place (`aria-expanded`) with the answers every other screen gives it; a finding
 * opens on its own page; anything else goes where it is worked on.
 *
 * On a phone, A7's swipe row wraps it (`frame`), handed the row's own actions: a swipe only reveals
 * or dismisses, and acting needs a tap.
 */
export function InboxRow({
  entry,
  expanded,
  onToggle,
  onDismiss,
  onCollapse,
  request,
  closed,
  frame,
  day,
  act,
}: {
  /** The request behind the row, where the server serves requests: what a question is answered by. */
  request?: BotRequest | undefined;
  /**
   * The request behind the row once it no longer waits, with the receipt the server wrote: the row
   * says who answered, where, when and what came of it (`RequestReceipt`).
   */
  closed?: BotRequest | undefined;
  /**
   * What the row takes on its own line, in place of its button: Reopen on a task done, Stop on one
   * worked on, Bring back to review on one dismissed. Its title still opens where it is worked on.
   */
  act?: ReactNode;
  /** The person's business day, from the list: what "today" means on the row's second line. */
  day?: TaskListDay | null | undefined;
  entry: TaskListEntry;
  expanded: boolean;
  /** Review or Answer pressed: open or close it in place. `byKey` when the keyboard pressed it. */
  onToggle: (byKey: boolean) => void;
  /** Dismiss, where it can be; none hides the button. */
  onDismiss?: () => void;
  /** Escape in the open row: close it and go back to its toggle. */
  onCollapse: () => void;
  frame?: (row: ReactNode, actions: InboxSwipeActions) => ReactNode;
}) {
  const action = rowAction(entry);
  const holder = rowBot(entry);
  // Who it is from, by the one rule every list reads: what the coordinator's Bot found is from the
  // checks across Bots in the new design, drawn with no Bot and opening the finding, never the Bot.
  // Until the rule is known, no name is said, so "Chief of Staff" is never drawn and then taken away.
  const listed = useListedBot();
  const said =
    holder && listed.ready ? listed.from(holder.id, holder.name) : undefined;
  const fromChecks = holder !== undefined && said !== holder.name;
  const bot = fromChecks ? undefined : holder;
  /*
   * A BOT ANOTHER HANDED WORK TO asks through the Bot the person talks to: the row names both,
   * "Designer via General Assistant", as the dock does (`askerWords`). The row's Bot is the one asking.
   */
  const asked = request ?? closed;
  const handed = asked && handedOn(asked) ? asked : undefined;
  const rosterName = useRosterNames(Boolean(handed) && Boolean(said));
  const through = handed && said ? rosterName(handed.botId) : undefined;
  const from = said && through ? `${said} via ${through}` : said;
  const orbSize = usePhone() ? 22 : 28;
  const answerId = useId();
  const Mark = MARKS[action.mark];
  // "Bot · 10:51 AM", or the state where it is the news: "Bot · Ready for review".
  // A dismissed one (in the history) says when it was dismissed.
  const when =
    entry.state === "dismissed" && entry.dismissedAt
      ? { doneAt: entry.dismissedAt, updatedAt: entry.updatedAt }
      : entry;
  // A routine's run that waits here holds the routine's times: "Bot · 10:51 AM · 2 runs skipped".
  const skipped = useRoutineSkips(entry);
  const meta = [
    from,
    rowNote(entry, day) || rowWhen(when, day),
    skipped > 0 ? skippedRunsWords(skipped) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const findingHref =
    entry.kind === "item" &&
    (entry.state === "needs_you" || (listed.ready && fromChecks)) &&
    entry.sourceId;
  // On Inbox, what is answered on its row opens here, never at a link back to this row.
  const found = entryPlace(entry);
  const place = found?.kind === "answer" ? null : found;
  const handoff = handoffBot(entry);

  const words = (
    <>
      {/* Its Bot's orb, or the mark of the checks across Bots or of what it is: never a blank. */}
      <InboxRowLead
        bot={bot}
        checks={fromChecks && listed.ready}
        entry={entry}
        pending={holder !== undefined && !listed.ready}
        size={orbSize}
      />
      <span className="inbox-row-words">
        <b>{entry.title}</b>
        <em
          data-asking-bot={handed ? handed.askingBotId : undefined}
          data-through-bot={through ? handed?.botId : undefined}
        >
          {meta}
        </em>
      </span>
    </>
  );

  let main: ReactNode;
  let toggle: ReactNode;
  const toggleBody = (
    <>
      <Mark aria-hidden="true" className="inbox-toggle-mark" />
      <span>{expanded ? "Close" : action.label}</span>
    </>
  );
  if (findingHref) {
    main = (
      <Link
        className="inbox-row-main"
        params={{ itemId: entry.sourceId }}
        to="/inbox/findings/$itemId"
      >
        {words}
      </Link>
    );
    toggle = (
      <Link
        aria-label={`${action.label} · ${entry.title}`}
        className="inbox-review-toggle"
        params={{ itemId: entry.sourceId }}
        to="/inbox/findings/$itemId"
      >
        {toggleBody}
      </Link>
    );
  } else if (action.expands) {
    const press = (event: { detail: number }) => onToggle(event.detail === 0);
    // The title opens where it is worked on, as every row's title does; Review or Answer opens it
    // in place. With nowhere to go, the title opens it in place too.
    main = place ? (
      <PlaceLink className="inbox-row-main" place={place}>
        {words}
      </PlaceLink>
    ) : (
      <button
        aria-controls={expanded ? answerId : undefined}
        aria-expanded={expanded}
        className="inbox-row-main"
        onClick={press}
        tabIndex={-1}
        type="button"
      >
        {words}
      </button>
    );
    toggle = (
      <button
        aria-controls={expanded ? answerId : undefined}
        aria-expanded={expanded}
        aria-label={`${expanded ? "Close" : action.label} · ${entry.title}`}
        className="inbox-review-toggle"
        data-expanded={expanded ? "" : undefined}
        onClick={press}
        type="button"
      >
        {toggleBody}
        <IconChevronDown aria-hidden="true" className="inbox-toggle-chevron" />
      </button>
    );
  } else if (handoff) {
    // A stalled hand-off, with no conversation: its Bot's Activity, where it is carried on.
    main = (
      <ActivityLink botId={handoff.id} className="inbox-row-main">
        {words}
      </ActivityLink>
    );
    toggle = (
      <ActivityLink
        botId={handoff.id}
        className="inbox-review-toggle"
        label={`${action.label} · ${entry.title}`}
      >
        {toggleBody}
      </ActivityLink>
    );
  } else if (place) {
    main = (
      <PlaceLink className="inbox-row-main" place={place}>
        {words}
      </PlaceLink>
    );
    toggle = (
      <PlaceLink
        aria-label={`${action.label} · ${entry.title}`}
        className="inbox-review-toggle"
        place={place}
      >
        {toggleBody}
      </PlaceLink>
    );
  } else {
    main = <div className="inbox-row-main">{words}</div>;
    toggle = null;
  }

  const row = (
    <article
      {...(bot?.avatarSeed ? finishAttributes(bot.avatarSeed, bot.finish) : {})}
      aria-label={entry.title}
      className="inbox-row"
      data-entry-key={entry.id}
      data-entry-kind={entry.kind}
      data-expanded={expanded ? "" : undefined}
      data-dismissable={onDismiss ? "" : undefined}
      data-routine-skipped={skipped > 0 ? skipped : undefined}
      data-speed={entry.speed}
      data-state={entry.state}
      // Taken over by the person, as its job's state says: In progress still, and theirs (`jobHeld`).
      data-job-held={jobHeld(entry) ? "" : undefined}
      data-closed={closed ? "" : undefined}
    >
      {/* One grid, as the design's row: the title, then dismiss and the action on its line, what
          opens under it across the row, then (on a phone, under an open row) dismiss in words. The
          order is the reading order: title, action, what opened, dismiss. */}
      {main}
      <div className="inbox-row-actions">{act ?? toggle}</div>
      {closed && !expanded ? (
        // How it closed, under its title: the row's own line says what it was.
        <RequestReceipt
          className="inbox-receipt"
          request={closed}
          variant="line"
        />
      ) : null}
      {expanded ? (
        // biome-ignore lint/a11y/useSemanticElements: what opens under a row is a named group of its answers, not a form's fieldset; Escape here closes it.
        <div
          aria-label={`${action.label} · ${entry.title}`}
          className="inbox-answer"
          id={answerId}
          onKeyDown={(event) => {
            if (
              pressedKey(event.nativeEvent) !== "Escape" ||
              event.defaultPrevented
            )
              return;
            event.stopPropagation();
            onCollapse();
          }}
          role="group"
        >
          {/* Later is the dock's alone (settled): here a request is answered or dismissed. */}
          <InboxAnswer closed={closed} entry={entry} request={request} />
        </div>
      ) : null}
      {onDismiss ? (
        <button
          aria-label={`Dismiss from review · ${entry.title}`}
          className="inbox-dismiss"
          onClick={onDismiss}
          type="button"
        >
          <IconX aria-hidden="true" />
          {/* Said beside the X on a phone, where it stands under an open row. */}
          <span>Dismiss from review</span>
        </button>
      ) : null}
    </article>
  );

  if (!frame) return row;
  return frame(row, {
    key: entry.id,
    title: entry.title,
    label: action.label,
    review: () => onToggle(false),
    ...(onDismiss ? { dismiss: onDismiss } : {}),
  });
}
