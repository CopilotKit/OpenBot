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
};

/** Said instead when the routines already run here (`released`). */
export const ROUTINES_HERE =
  "Your routines already run here, so your earlier OpenBot stays stopped until it's removed.";

/** Said on the screen while the removal waits: the routines run nowhere until the person confirms. */
export const ROUTINES_WAIT = "Your routines start here once you confirm.";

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
  const confirm = () => {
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
              Remove earlier OpenBot
            </button>
          </div>
        </>
      }
    >
      {toConfirm.released ? (
        <StatusLine working={false}>
          Everything moved and was checked. Your earlier OpenBot isn't removed
          until you confirm. {ROUTINES_HERE}
        </StatusLine>
      ) : (
        <>
          <StatusLine working={false}>
            Everything moved and was checked. Your earlier OpenBot is stopped,
            and isn't removed until you confirm. To copy something from it, open
            your earlier OpenBot app, then come back here.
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

/** The move that waits for the person, either move's, or null (`move_waiting_now`). */
export function moveWaitingNow(): Promise<ToConfirm | null> {
  return invoke<ToConfirm | null>("move_waiting_now");
}
