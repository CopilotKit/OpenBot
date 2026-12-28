import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { asProblem, InlineFailure, type Problem } from "./Problem";
import { SetupPage } from "./SetupPage";
import { StatusLine } from "./SetupProgress";

/**
 * A note of the move, as the shell sends it (`move_to_cloud::MoveNote`): the server's sentence and
 * what it names, already plain text. Shown as text only, never as markup or links.
 */
export type MoveNote = {
  text: string;
  items: string[];
  actFirst: boolean;
};

/** What the person reads and confirms before the earlier OpenBot is removed (`ToConfirm`). */
export type ToConfirm = {
  notes: MoveNote[];
  /** The key of this exact move: the confirmation counts only for it. */
  key: string;
  /** The routines already run here: the earlier OpenBot stays stopped, and isn't to be started. */
  released?: boolean;
  /** The last check was answered. False: it is asked again, and nothing is said as checked. */
  checked?: boolean;
  /** The removal waits for the person's confirmation. False: the way on finishes without one. */
  confirmNeeded?: boolean;
};

/** Said instead when the routines already run here (`released`). */
export const ROUTINES_HERE =
  "Your routines already run here, so your earlier OpenBot stays stopped until it's removed.";

/** Said on the screen while the removal waits: the routines run nowhere until the person confirms. */
export const ROUTINES_WAIT = "Your routines start here once you confirm.";

/**
 * Each item of a note, with the earlier OpenBot's text for it, as the shell reads it from what the
 * move kept of its export (`move_earlier_text`). `why`: why its text isn't shown, and where it
 * still is.
 */
export type EarlierItem = {
  text: string | null;
  why?: string | null;
  /**
   * What the person has of it (`move_earlier::Look`): its text shown; only part of it shown;
   * nothing, where the server names nothing; a file only a saved copy holds; or missing, only in
   * the earlier OpenBot.
   */
  look?: "shown" | "partly" | "nothing" | "inCopy" | "missing";
};

/** A saved copy, as `move_save_earlier` answers (`move_earlier::Saved`). */
export type SavedCopy = {
  path: string;
  files?: string | null;
  /** For each note's items, whether this copy or one saved before it for the move holds it. */
  inCopy: boolean[][];
  /** Each item whose file couldn't be saved, by its name. */
  notSaved: string[];
};

/*
 * What the screen says beside Remove, together so it is changed in one place: what a removal takes,
 * the box that removes it without what is listed, and that nothing changes until Remove is pressed.
 */

/** Said beside Remove: what isn't shown is in no copy, and is gone once it is removed. */
export const REMOVE_GONE =
  "Keys, addresses, pictures and files sent in chats, and other values that aren't shown here aren't in a saved copy either. Once your earlier OpenBot is removed, they're gone.";

/** The box, right under `REMOVE_GONE`, for each item the removal goes without (`WITHOUT_LISTED`). */
export const REMOVE_WITHOUT =
  "Remove it without the things listed above. They can't be recovered.";

/** Above the list of what the removal goes without, under the notes, where the page scrolls. */
export const WITHOUT_LISTED =
  "Removing your earlier OpenBot goes without these:";

/** Said beside Remove: nothing happens to the earlier OpenBot until the person presses it. */
export const NOTHING_UNTIL_REMOVE =
  "Nothing changes until you choose Remove earlier OpenBot. Until then, your earlier OpenBot stays stopped on this computer, with everything in it.";

/** Said beside Remove while a file only a saved copy holds isn't saved yet. */
export const REMOVE_WAITS_COPY =
  "Some files above can't be shown here. Choose Save a copy to keep them before you remove your earlier OpenBot.";

/** What the person has of `item` (`EarlierItem.look`), from a shell that doesn't say. */
function lookOf(item: EarlierItem | undefined): EarlierItem["look"] {
  if (!item) return "missing";
  return item.look ?? (item.text ? "shown" : "missing");
}

/** Said under an item whose earlier text isn't shown, when the shell doesn't say (`move_earlier::NOT_SHOWN`). */
export const EARLIER_NOT_SHOWN =
  "This can't be shown here. It is still in your earlier OpenBot, which stays stopped on this computer until you remove it.";

/** Said when the kept copy can't be read (`move_earlier::UNREADABLE`). */
export const EARLIER_UNREADABLE =
  "OpenBot couldn't read the copy it kept of your earlier OpenBot, so nothing can be shown under the items. Everything is still in your earlier OpenBot, which stays stopped on this computer until you remove it.";

/** Said when the key read isn't the move that waits now (`move_earlier::NOT_WAITING_NOW`). */
export const EARLIER_NOT_WAITING =
  "This is no longer the move that waits on this computer, so nothing can be shown under the items. Reopen the move to see the one that waits.";

/** Said when the move's record can't be read (`move_earlier::RECORD_UNREADABLE`). */
export const EARLIER_RECORD_UNREADABLE =
  "OpenBot couldn't read its record of the move, so nothing can be shown under the items. Check there's room on the disk, then reopen the move. Everything is still in your earlier OpenBot, which stays stopped on this computer until you remove it.";

/**
 * What the main text says when `move_earlier_text` fails, by its kind: a different move waits now,
 * the move's record can't be read, or the kept copy can't. Any other failure says its own sentence.
 */
function earlierFailed(problem: Problem): string {
  switch (problem.kind) {
    case "move-not-waiting":
      return EARLIER_NOT_WAITING;
    case "move-record-unreadable":
      return EARLIER_RECORD_UNREADABLE;
    case "earlier-unreadable":
      return EARLIER_UNREADABLE;
    default:
      return problem.said;
  }
}

/**
 * Said beside Save a copy: the copy holds the text shown, as typed. Never "the full text": a
 * record's addresses and keys aren't kept (`move_earlier::SOME_NOT_SHOWN`).
 */
export const COPY_HOLDS_SHOWN =
  "A saved copy holds the text shown here, including anything typed into it, such as a key. It's yours, and stays where you save it.";

/** Said when finishing found no move on record: nothing was removed, and nothing finished. */
export const NO_MOVE_WAITING =
  "No move is waiting to finish on this computer, so nothing was removed.";

/**
 * The move is done and checked, and the earlier OpenBot is stopped but not removed: the notes, each
 * with what it names and the earlier OpenBot's text for it, and one way on, to confirm. There is no
 * way to keep the earlier OpenBot: the move isn't finished until the person confirms. The app opens
 * here again after a restart until they do (`move_waiting_now`).
 *
 * The earlier OpenBot is never started or opened from here: it stays stopped so that one OpenBot
 * answers and the routines run in one place at most. Its text is shown from what the move kept
 * (`move_earlier_text`), and Save a copy writes it to a folder the person picks
 * (`move_save_earlier`). Neither confirms anything.
 *
 * `onConfirmed` runs once the confirmation is saved (`move_confirm`): the caller finishes the move
 * (`scv1_move_run`, or `move_finish`), which checks it again before anything is removed.
 */
export function MoveConfirm({
  toConfirm,
  onConfirmed,
  problem: shown = null,
}: {
  toConfirm: ToConfirm;
  onConfirmed: () => void;
  /** Why the last try to finish didn't, from the caller. */
  problem?: Problem | null;
}) {
  const [problem, setProblem] = useState<Problem | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [earlier, setEarlier] = useState<EarlierItem[][] | null>(null);
  /** Why the earlier text can't be shown, or null while it can. */
  const [unreadable, setUnreadable] = useState<string | null>(null);
  /** The earlier text, or why it can't be read, has arrived for this key. */
  const [arrived, setArrived] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<SavedCopy | null>(null);
  /**
   * Each item a copy saved so far holds, by note and item: saved files stay where they went. Null
   * until a copy is saved.
   */
  const [inCopy, setInCopy] = useState<boolean[][] | null>(null);
  /**
   * The key and list the person ticked the box for, as one text: the box counts only for this move
   * and this exact list, and is never ticked for them.
   */
  const [ticked, setTicked] = useState<string | null>(null);
  /** The lists the person chose Show all on: a note's items by its index, or `NOTES`. */
  const [opened, setOpened] = useState<ReadonlySet<number>>(new Set());
  const toggle = (list: number) =>
    setOpened((was) => {
      const now = new Set(was);
      if (!now.delete(list)) now.add(list);
      return now;
    });
  const key = toConfirm.key;
  useEffect(() => {
    let current = true;
    setEarlier(null);
    setUnreadable(null);
    setArrived(false);
    setSaved(null);
    setInCopy(null);
    setTicked(null);
    invoke<EarlierItem[][] | null>("move_earlier_text", { key }).then(
      (read) => {
        if (!current) return;
        setEarlier(read ?? null);
        setArrived(true);
      },
      (error) => {
        if (!current) return;
        setEarlier(null);
        setUnreadable(earlierFailed(asProblem(error)));
        setArrived(true);
      },
    );
    return () => {
      current = false;
    };
  }, [key]);
  const named = toConfirm.notes.some((note) => note.items.length > 0);
  const saveCopy = () => {
    setSaving(true);
    setSaved(null);
    setProblem(null);
    invoke<SavedCopy | null>("move_save_earlier", { key }).then(
      (copy) => {
        setSaving(false);
        setSaved(copy ?? null);
        // What every copy saved for this move holds, as the shell counts it when Remove confirms.
        if (copy) setInCopy(copy.inCopy);
      },
      (error) => {
        setSaving(false);
        setProblem(asProblem(error));
      },
    );
  };
  const checked = toConfirm.checked !== false;
  const confirmNeeded = toConfirm.confirmNeeded !== false;
  const confirm = () => {
    // Nothing to confirm, or Check again: the way on asks the check again and confirms nothing.
    // The notes that come back ask the person, where they must confirm.
    if (!checked || !confirmNeeded) {
      onConfirmed();
      return;
    }
    setConfirming(true);
    setProblem(null);
    invoke("move_confirm", { key: toConfirm.key, without }).then(
      () => {
        setConfirming(false);
        onConfirmed();
      },
      (error) => {
        setConfirming(false);
        setProblem(asProblem(error));
      },
    );
  };
  // Remove waits until the person can see what it removes, or why it can't be shown.
  const removing = checked && confirmNeeded;
  // What the person has of each item. A file only a copy holds counts as shown once a copy holds
  // it, and as missing once a copy failed to.
  const held = toConfirm.notes.flatMap((note, index) =>
    note.items.map((item, at) => {
      const look = unreadable ? "missing" : lookOf(earlier?.[index]?.[at]);
      if (look !== "inCopy" || !inCopy) return { item, look };
      return { item, look: inCopy[index]?.[at] ? "shown" : "missing" };
    }),
  );
  // And while a file a copy can hold isn't saved.
  const unsaved = arrived && held.some(({ look }) => look === "inCopy");
  // What the removal goes without: each item missing or only partly shown, in the notes' order.
  const without = arrived
    ? held
        .filter(({ look }) => look === "missing" || look === "partly")
        .map(({ item }) => item)
    : [];
  const missing = without.length > 0;
  const withoutListed = named && removing && missing;
  const agreeing = JSON.stringify([key, without]);
  const agreed = !missing || ticked === agreeing;
  const failure = problem ?? shown;
  const look = !named
    ? ""
    : unreadable
      ? ` ${unreadable}`
      : missing || held.some(({ look }) => look === "inCopy")
        ? " Below is your earlier OpenBot's text for what can be shown here: copy what you want, or choose Save a copy."
        : " Below is your earlier OpenBot's text for each thing to look at: copy what you want, or choose Save a copy.";
  // What to do, as the page's main text.
  const lede = !checked
    ? "The move's last check isn't settled yet, so your earlier OpenBot stays stopped and isn't removed. Check again to finish the move."
    : toConfirm.released
      ? `Everything moved and was checked. ${confirmNeeded ? "Your earlier OpenBot isn't removed until you confirm. " : ""}${ROUTINES_HERE}${look}`
      : `Everything moved and was checked. Your earlier OpenBot stays stopped, and isn't removed until you confirm.${look}`;
  return (
    <SetupPage
      heading="Before your earlier OpenBot is removed"
      lede={lede}
      footer={
        <>
          {failure && <InlineFailure problem={failure} />}
          {saved && (
            <p className="caution" role="status">
              Saved a copy to {saved.path}.
              {saved.notSaved.length > 0 &&
                ` These files couldn't be saved with it: ${saved.notSaved.join(", ")}.`}
            </p>
          )}
          {named && <p className="caution">{COPY_HOLDS_SHOWN}</p>}
          {named && removing && <p className="caution">{REMOVE_GONE}</p>}
          {withoutListed && (
            <div className="remove-without">
              <label>
                <input
                  type="checkbox"
                  aria-describedby="remove-without"
                  checked={ticked === agreeing}
                  onChange={(event) =>
                    setTicked(event.target.checked ? agreeing : null)
                  }
                />
                {REMOVE_WITHOUT}
              </label>
            </div>
          )}
          {named && removing && (
            <p className="caution">{NOTHING_UNTIL_REMOVE}</p>
          )}
          {removing && unsaved && (
            <p className="caution">{REMOVE_WAITS_COPY}</p>
          )}
          <div className="row">
            {named && (
              <button
                type="button"
                className="quiet"
                disabled={confirming || saving}
                onClick={saveCopy}
              >
                {saving ? "Saving…" : "Save a copy"}
              </button>
            )}
            <button
              type="button"
              disabled={
                confirming ||
                (removing && (!arrived || (named && (unsaved || !agreed))))
              }
              onClick={confirm}
            >
              {!checked
                ? "Check again"
                : confirmNeeded
                  ? "Remove earlier OpenBot"
                  : "Finish the move"}
            </button>
          </div>
        </>
      }
    >
      {checked && !toConfirm.released && (
        <StatusLine working={false}>{ROUTINES_WAIT}</StatusLine>
      )}
      <div id="move-notes">
        {shownFirst(toConfirm.notes, opened.has(NOTES)).map((note, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: notes come in the server's order and don't move.
          <section key={index} aria-label={note.text}>
            <StatusLine working={false}>{note.text}</StatusLine>
            {note.items.length > 0 && (
              <ul id={`move-note-${index}`} className="move-note-items">
                {shownFirst(note.items, opened.has(index)).map((item, at) => {
                  const was = earlier?.[index]?.[at];
                  return (
                    // biome-ignore lint/suspicious/noArrayIndexKey: as above.
                    <li key={at}>
                      {item}
                      {earlier && !was ? (
                        <p className="caution">{EARLIER_NOT_SHOWN}</p>
                      ) : (
                        was &&
                        (was.text ? (
                          <pre className="earlier-text">{was.text}</pre>
                        ) : was.look === "nothing" ? null : (
                          <p className="caution">
                            {was.why ?? EARLIER_NOT_SHOWN}
                          </p>
                        ))
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
            <ShowAll
              total={note.items.length}
              open={opened.has(index)}
              controls={`move-note-${index}`}
              onToggle={() => toggle(index)}
            />
          </section>
        ))}
      </div>
      <ShowAll
        total={toConfirm.notes.length}
        notes
        open={opened.has(NOTES)}
        controls="move-notes"
        onToggle={() => toggle(NOTES)}
      />
      {withoutListed && (
        // In the part that scrolls, so a long list never pushes the notes or Remove out of view.
        <section aria-label={WITHOUT_LISTED}>
          <StatusLine working={false}>{WITHOUT_LISTED}</StatusLine>
          <ul id="remove-without" className="remove-without-items">
            {without.map((item, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: two items may share a name.
              <li key={at}>{item}</li>
            ))}
          </ul>
        </section>
      )}
    </SetupPage>
  );
}

/** How many notes, and items of a note, the screen shows until the person chooses Show all. */
export const FIRST_SHOWN = 20;

/** Where `opened` marks the list of notes itself, rather than one note's items. */
const NOTES = -1;

/** The first `FIRST_SHOWN` of `all`, or every one once the person chose Show all. */
function shownFirst<T>(all: T[], open: boolean): T[] {
  return open ? all : all.slice(0, FIRST_SHOWN);
}

/**
 * Under a list longer than `FIRST_SHOWN`: how many more there are and where, and the button that
 * shows them (Show all) or goes back to the first ones (Show fewer). Its own element, never an item
 * of the list, so an item can't be read as it. Every name is on the screen before the person
 * confirms, and in the saved copy.
 */
function ShowAll({
  total,
  notes = false,
  open,
  controls,
  onToggle,
}: {
  total: number;
  notes?: boolean;
  open: boolean;
  controls: string;
  onToggle: () => void;
}) {
  if (total <= FIRST_SHOWN) return null;
  const more = total - FIRST_SHOWN;
  return (
    <div className="show-all">
      {!open && (
        <p className="move-more">
          And {more} more{notes ? (more === 1 ? " note" : " notes") : ""}:
          choose Show all to see {more === 1 ? "it" : "them"}.
        </p>
      )}
      <button
        type="button"
        className="text-link"
        aria-expanded={open}
        aria-controls={controls}
        onClick={onToggle}
      >
        {open
          ? `Show fewer${notes ? " notes" : ""}`
          : `Show all ${total}${notes ? " notes" : ""}`}
      </button>
    </div>
  );
}

/**
 * The move that waits for the person, either move's, or null (`move_waiting_now`). `cloud`: only the
 * move to OpenBot Cloud's, as a launch on this computer asks it.
 */
export function moveWaitingNow(
  only: { cloud?: boolean } = {},
): Promise<ToConfirm | null> {
  return only.cloud
    ? invoke<ToConfirm | null>("move_waiting_now", { cloud: true })
    : invoke<ToConfirm | null>("move_waiting_now");
}

/**
 * Whether a finish that didn't finish ended the move: nothing of it is on record now
 * (`move_waiting_now`), as after an answer that said nothing went. False when that can't be read:
 * the move still waits.
 */
export function moveEnded(only: { cloud?: boolean } = {}): Promise<boolean> {
  return moveWaitingNow(only).then(
    (waiting) => waiting === null,
    () => false,
  );
}
