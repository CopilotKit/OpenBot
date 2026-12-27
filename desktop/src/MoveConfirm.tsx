import { invoke } from "@tauri-apps/api/core";
import { useState } from "react";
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

/** Said when finishing found no move on record: nothing was removed, and nothing finished. */
export const NO_MOVE_WAITING =
  "No move is waiting to finish on this computer, so nothing was removed.";

/**
 * The move is done and checked, and the earlier OpenBot is stopped but not removed: the notes, each
 * with what it names, and one way on, to confirm. There is no way to keep the earlier OpenBot: the
 * move isn't finished until the person confirms. The app opens here again after a restart until
 * they do (`move_waiting_now`).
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
    invoke("move_confirm", { key: toConfirm.key }).then(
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
  const failure = problem ?? shown;
  return (
    <SetupPage
      heading="Before your earlier OpenBot is removed"
      footer={
        <>
          {failure && <InlineFailure problem={failure} />}
          <div className="row">
            <button type="button" disabled={confirming} onClick={confirm}>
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
      {!checked ? (
        <StatusLine working={false}>
          The last check of the move got no answer, so your earlier OpenBot
          stays stopped and isn't removed. Check again to finish the move.
        </StatusLine>
      ) : toConfirm.released ? (
        <StatusLine working={false}>
          Everything moved and was checked.{" "}
          {confirmNeeded &&
            "Your earlier OpenBot isn't removed until you confirm. "}
          {ROUTINES_HERE}
        </StatusLine>
      ) : (
        <>
          <StatusLine working={false}>
            Everything moved and was checked. Your earlier OpenBot is stopped,
            and isn't removed until you confirm. To copy something from it, open
            your earlier OpenBot app, then come back here: you confirm once more
            after it ran.
          </StatusLine>
          <StatusLine working={false}>{ROUTINES_WAIT}</StatusLine>
        </>
      )}
      {toConfirm.notes.map((note, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: notes come in the server's order and don't move.
        <section key={index} aria-label={note.text}>
          <StatusLine working={false}>{note.text}</StatusLine>
          {note.items.length > 0 && (
            <ul>
              {note.items.map((item, at) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: as above.
                <li key={at}>{item}</li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </SetupPage>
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
