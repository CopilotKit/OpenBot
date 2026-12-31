import { Link } from "@tanstack/react-router";
import { type ReactNode, useId } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  IconAlertTriangle,
  IconArrowUpRight,
  IconBulb,
  IconChecklist,
  IconChevronDown,
  IconMessageQuestion,
  IconShieldCheck,
  IconX,
} from "@/components/icons";
import { PlaceLink } from "@/components/tasks-list/place-link";
import type { TaskListEntry } from "@/lib/api/generated/model";
import { finishAttributes } from "@/lib/finish";
import { pressedKey } from "@/lib/hotkeys/hotkeys";
import { type RowAction, rowAction, rowBot } from "@/lib/inbox/model";
import { relativeTime } from "@/lib/relative-time";
import { entryPlace } from "@/lib/tasks-list/place";
import { InboxAnswer } from "./answer";
import { usePhone } from "./use-phone";

/** What a phone's swipe row is handed: the row's own actions, kept here with their mutations. */
export type InboxSwipeActions = {
  /** Open the row: Review or Answer in place, or go where it is worked on. */
  review: () => void;
  /** Take it off For review, where it can be (findings and questions). */
  dismiss?: () => void;
};

const MARKS: Record<RowAction["mark"], typeof IconChecklist> = {
  approval: IconShieldCheck,
  question: IconMessageQuestion,
  task: IconChecklist,
  finding: IconBulb,
  computer: IconChecklist,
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
  onLater,
  frame,
}: {
  /** Later, where a request stands behind the row: saved at the version the person saw. */
  onLater?: () => void;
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
  const bot = rowBot(entry);
  const orbSize = usePhone() ? 22 : 28;
  const answerId = useId();
  const Mark = MARKS[action.mark];
  const meta = [
    bot?.name,
    entry.doneAt
      ? `Done ${relativeTime(entry.doneAt)}`
      : relativeTime(entry.updatedAt),
  ]
    .filter(Boolean)
    .join(" · ");
  const findingHref =
    entry.kind === "item" && entry.state === "needs_you" && entry.sourceId;
  const place = entryPlace(entry);

  const words = (
    <>
      {bot ? (
        <span aria-hidden="true" className="inbox-orb">
          <BotOrb
            name={bot.name}
            seed={bot.avatarSeed ?? bot.id}
            size={orbSize}
          />
        </span>
      ) : (
        <span aria-hidden="true" className="inbox-orb" />
      )}
      <span className="inbox-row-words">
        <b>{entry.title}</b>
        <em>{meta}</em>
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
    main = (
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
      {...(bot ? finishAttributes(bot.avatarSeed ?? bot.id) : {})}
      aria-label={entry.title}
      className="inbox-row"
      data-entry-key={entry.id}
      data-entry-kind={entry.kind}
      data-expanded={expanded ? "" : undefined}
      data-speed={entry.speed}
      data-state={entry.state}
    >
      <div
        className="inbox-row-short"
        data-dismissable={onDismiss ? "" : undefined}
      >
        {main}
        {onDismiss ? (
          <button
            aria-label={`Dismiss from review · ${entry.title}`}
            className="inbox-dismiss"
            onClick={onDismiss}
            type="button"
          >
            <IconX aria-hidden="true" />
          </button>
        ) : null}
        <div className="inbox-row-actions">{toggle}</div>
      </div>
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
          <InboxAnswer entry={entry} />
          {onLater ? (
            <div className="inbox-answer-actions">
              <button
                aria-label={`Later · ${entry.title}`}
                className="inbox-act"
                data-quiet=""
                onClick={onLater}
                type="button"
              >
                Later
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </article>
  );

  if (!frame) return row;
  return frame(row, {
    review: () => onToggle(false),
    ...(onDismiss ? { dismiss: onDismiss } : {}),
  });
}
