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
  /** The note is about more items than it names: Remove isn't offered (`NOT_ALL_LISTED`). */
  unlisted?: boolean;
};

/** Said instead of Remove while a note is about more items than it names (`move_waiting`). */
export const NOT_ALL_LISTED =
  "Not every changed item could be listed here, so your earlier OpenBot stays and nothing is lost. Copy what you want from it, then check again.";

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
  /**
   * Whether parts of a conversation never reached the earlier OpenBot's database, as the move
   * counted it. Absent where the move counted nothing.
   */
  quarantine?: "nothing" | "some" | "unknown" | null;
  /** What of skills a move to OpenBot Cloud leaves (`SkillsLeft`). Absent: not said. */
  skillsLeft?: SkillsLeft | null;
  /**
   * Finishing the move keeps the earlier OpenBot on this computer, stopped, instead of removing it:
   * the same check its finish keeps it by. Absent or false: it is removed.
   */
  sourceStays?: boolean;
  /**
   * The last check got no answer and the routines can't run in OpenBot Cloud: the person may give
   * the move up and use OpenBot on this computer again (`GiveUpMove`).
   */
  wayBack?: boolean;
  /** Why the move can't be given up, where its last check got no answer. */
  noWayBack?: string;
  /** Of each kind, how many aren't here or aren't up to date. Absent: none of any kind. */
  numbers?: MoveNumber[];
  /**
   * The Skills the move leaves out: the earlier OpenBot stays, unless `skillsChoice` lets the person
   * have it removed with them. Absent: every one came.
   */
  skillsLeftOut?: {
    /** The names of the person's own; empty for a Skill without a name. */
    own: string[];
    /** How many aren't known to be the person's own. */
    others: number;
  };
  /** Of those Skills, the ones this OpenBot didn't take: a finished line for each, with why. */
  skillsNotTaken?: string[];
  /** The person may have the earlier OpenBot removed with the Skills left out. */
  skillsChoice?: boolean;
  /** Why the earlier OpenBot stays, as a finished sentence. It wins over `skillsChoice`. */
  staysWhy?: string;
};

/** Of one kind, in words, what isn't here or isn't up to date. */
export type MoveNumber = {
  label: string;
  leftOut: number;
  /** Changed since an earlier move brought them, and here as that move brought them. */
  keptFirstCopy: number;
  noLongerHere: number;
};

/** Above the list of `numbers`. */
export const NUMBERS_LISTED = "Some things didn't move, or aren't up to date:";

/** Above the list of `skillsLeftOut`. */
export const SKILLS_LISTED = "Skills your Bots learned that didn't move:";

/** Said while the Skills left out keep the earlier OpenBot (`skillsLeftOut`). */
export const SKILLS_KEEP =
  "Some Skills your Bots learned didn't move, so your earlier OpenBot stays on this computer, and nothing of it is removed.";

/** The box that has the earlier OpenBot removed with the Skills left out. Never ticked for them. */
export const REMOVE_WITH_SKILLS =
  "Remove my earlier OpenBot together with the Skills listed above. This can't be undone.";

/** A kind's counts above zero, in words. */
function numberText(number: MoveNumber): string {
  const said = [
    number.leftOut > 0 && `${number.leftOut} didn't move`,
    number.keptFirstCopy > 0 &&
      `${number.keptFirstCopy} without the latest changes`,
    number.noLongerHere > 0 && `${number.noLongerHere} no longer here`,
  ].filter(Boolean);
  return `${number.label}: ${said.join(", ")}`;
}

/** What only a removal makes true or asks for, as the sentences on this screen say it. */
const OF_REMOVAL =
  /before you remove|until you remove|OpenBot is removed|Removing (?:it|your earlier OpenBot)|Remove earlier OpenBot/;

/** `text` without its sentences about a removal, for a move that keeps the earlier OpenBot. */
function withoutRemoval(text: string): string {
  return (text.match(/[\s\S]+?(?:\.\s+|$)/g) ?? [])
    .filter((sentence) => !OF_REMOVAL.test(sentence))
    .join("")
    .trimEnd();
}

/** Said with the way back (`GiveUpMove`): what stays where, and that the move can be made again. */
export const WAY_BACK =
  "OpenBot on this computer is stopped, and nothing was removed from it. You can use it again instead of finishing the move. What was copied to OpenBot Cloud stays there with its routines off, and you can move again later.";

/**
 * Gives the move up (`move_give_up`): on record for good before anything starts, then the shell loads
 * setup again, which starts OpenBot here. OpenBot Cloud isn't asked. A refusal changes nothing.
 */
export function GiveUpMove({
  moveKey,
  disabled,
  onProblem,
}: {
  moveKey: string;
  disabled: boolean;
  onProblem: (problem: Problem | null) => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="quiet"
      disabled={disabled || busy}
      onClick={() => {
        setBusy(true);
        onProblem(null);
        invoke("move_give_up", { key: moveKey })
          .catch((error) => onProblem(asProblem(error)))
          .finally(() => setBusy(false));
      }}
    >
      Use OpenBot on this computer again
    </button>
  );
}

/** Said in place of what Remove removes, when finishing the move keeps the earlier OpenBot. */
export const SOURCE_STAYS =
  "Your earlier OpenBot isn't removed: it stays stopped on this computer, with its conversations and saved keys, and its routines are off. You can remove it later in Settings > Computer > Earlier OpenBot on this computer.";

/** `REMOVE_WAITS_COPY`, when finishing the move keeps the earlier OpenBot. */
export const FINISH_WAITS_COPY =
  "Some files above can't be shown here. Choose Save a copy of them before you finish the move.";

/** What of skills a move to OpenBot Cloud leaves, as the shell reads it of the earlier OpenBot. */
export type SkillsLeft = {
  /** The move's removal deletes the earlier OpenBot's backend, which holds what it learned. */
  sourceRemoved: boolean;
  /** Bot Admin is off there, and files are kept with skills that don't belong to a Bot. */
  filesStay: boolean;
};

/** Said above Remove when parts of a conversation never reached the earlier OpenBot's database. */
export const NEVER_REACHED =
  "Parts of your recent conversations or recordings never reached your earlier OpenBot's database, so they won't move. Removing it deletes them. You can keep your earlier OpenBot for now, and copy what you need from it.";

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

/*
 * On the move from the earlier OpenBot into this one (`native`), the earlier OpenBot is never opened
 * again: this app took its place, and quitting at this screen puts it back only for the move to run
 * again at the next launch. So the screen says the copy is made from here, and never that the earlier
 * OpenBot stays stopped until it is removed.
 */

/** In place of a note's or an item's "copy what you want from your earlier OpenBot" (`native`). */
export const COPY_FROM_HERE =
  "Its text from your earlier OpenBot is shown below. Copy what you want from here before you remove it.";

/** `NOTHING_UNTIL_REMOVE` on the move from the earlier OpenBot (`native`). */
export const NOTHING_REMOVED_UNTIL_REMOVE =
  "Nothing is removed until you choose Remove earlier OpenBot.";

/** `EARLIER_NOT_SHOWN` on the move from the earlier OpenBot (`native`). */
export const NOT_SHOWN_DELETED =
  "This can't be shown here. Removing your earlier OpenBot deletes it.";

/** Said when an item was too large to keep (`move_earlier::LEFT_OUT`). */
export const EARLIER_LEFT_OUT =
  "This was too large to keep here with everything else, so it can't be shown. It is still in your earlier OpenBot, which stays stopped on this computer until you remove it.";

/** `EARLIER_LEFT_OUT` on the move from the earlier OpenBot (`native`). */
export const LEFT_OUT_DELETED =
  "This was too large to keep here with everything else, so it can't be shown. Removing your earlier OpenBot deletes it.";

/** Said first in an item's text when part of it was too large to keep (`move_earlier::PART_LEFT_OUT`). */
export const EARLIER_PART_LEFT_OUT =
  "Not all of this could be kept here: some of it was too large to keep with everything else, and isn't shown below. All of it is still in your earlier OpenBot, which stays stopped on this computer until you remove it.";

/** `EARLIER_PART_LEFT_OUT` on the move from the earlier OpenBot (`native`). */
export const PART_LEFT_OUT_DELETED =
  "Not all of this could be kept here: some of it was too large to keep with everything else, and isn't shown below. Removing your earlier OpenBot deletes what isn't shown.";

/** Said first in a record's text when some of its fields aren't kept (`move_earlier::SOME_NOT_SHOWN`). */
export const EARLIER_SOME_NOT_SHOWN =
  "Some settings aren't shown here, such as addresses and keys. They are still in your earlier OpenBot.";

/** `EARLIER_SOME_NOT_SHOWN` on the move from the earlier OpenBot (`native`). */
export const SOME_NOT_SHOWN_DELETED =
  "Some settings aren't shown here, such as addresses and keys. Removing your earlier OpenBot deletes them.";

/** `ROUTINES_HERE` on the move from the earlier OpenBot (`native`). */
const NATIVE_ROUTINES_HERE = "Your routines already run here.";

/** The note's sentence that sends the person to the earlier OpenBot to copy from it. */
const COPY_FROM_EARLIER =
  /\s*Copy what you want(?: to keep)? from your earlier OpenBot(?: before you remove it)?\./;

/** The same, at the end of an item (`move_to_cloud::plain_item`, or the server's own words). */
const ITEM_COPY_FROM_EARLIER =
  /; copy what you want from (?:it|your earlier OpenBot)$/;

/**
 * A note's or an item's text on the move from the earlier OpenBot: where it says to copy from the
 * earlier OpenBot, it says to copy from here when its text is shown here (`shown`), and nothing when
 * it isn't, since there is then nothing here to copy.
 */
function copyFromHere(text: string, shown: boolean, item: boolean): string {
  const said = item ? ITEM_COPY_FROM_EARLIER : COPY_FROM_EARLIER;
  return text.replace(
    said,
    shown ? `${item ? "." : ""} ${COPY_FROM_HERE}` : "",
  );
}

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
 * What the shell (`move_earlier`) or this screen says of the earlier text, as it is said on the move
 * from the earlier OpenBot (`native`). Anything else is said as it came.
 */
const NATIVE_WORDS: Record<string, string> = {
  [EARLIER_NOT_SHOWN]: NOT_SHOWN_DELETED,
  [EARLIER_LEFT_OUT]: LEFT_OUT_DELETED,
  [EARLIER_UNREADABLE]:
    "OpenBot couldn't read the copy it kept of your earlier OpenBot, so nothing can be shown under the items. Nothing is removed until you choose Remove earlier OpenBot.",
  [EARLIER_RECORD_UNREADABLE]:
    "OpenBot couldn't read its record of the move, so nothing can be shown under the items. Check there's room on the disk, then reopen the move. Nothing is removed until you choose Remove earlier OpenBot.",
};

/** `said` as the move from the earlier OpenBot says it (`native`), or as it came. */
function saidFor(native: boolean, said: string): string {
  return native ? (NATIVE_WORDS[said] ?? said) : said;
}

/** What the shell says first in an item's earlier text, as the move from the earlier OpenBot says it. */
const NATIVE_FIRST = new Map([
  [EARLIER_PART_LEFT_OUT, PART_LEFT_OUT_DELETED],
  [EARLIER_SOME_NOT_SHOWN, SOME_NOT_SHOWN_DELETED],
]);

/**
 * An item's earlier text as the move from the earlier OpenBot says it: only its first paragraphs,
 * while each is one the shell says first (`NATIVE_FIRST`), each passed through `say`.
 */
function textFor(
  native: boolean,
  text: string,
  say: (text: string) => string,
): string {
  const parts = text.split("\n\n");
  for (let at = 0; at < parts.length; at++) {
    const said = NATIVE_FIRST.get(parts[at]);
    if (!said) break;
    parts[at] = say(native ? said : parts[at]);
  }
  return parts.join("\n\n");
}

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
  "A saved copy holds the text shown here as plain text, including any key or password typed into a message, a memory or a file. It's yours, and stays where you save it: keep it somewhere only you can open.";

/** Said when finishing found no move on record: nothing was removed, and nothing finished. */
export const NO_MOVE_WAITING =
  "No move is waiting to finish on this computer, so nothing was removed.";

/**
 * The move is done and checked, and the earlier OpenBot is stopped but not removed: the notes, each
 * with what it names and the earlier OpenBot's text for it, and one way on, to confirm. There is no
 * way to keep the earlier OpenBot: the move isn't finished until the person confirms. The app opens
 * here again after a restart until they do (`move_waiting_now`). Only a move whose check got no answer
 * has a way back (`GiveUpMove`).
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
  notMoved = null,
  beforeRemove = null,
  native = false,
  aboveButton = [],
}: {
  toConfirm: ToConfirm;
  onConfirmed: () => void;
  /**
   * The move from the earlier OpenBot into this one, whose app took its place: the copy is made
   * from this screen, never from the earlier OpenBot (`COPY_FROM_HERE`).
   */
  native?: boolean;
  /** What the move doesn't carry, said again above the notes while the removal waits. */
  notMoved?: string | null;
  /** Said on its own line right above Remove, while the removal waits. */
  beforeRemove?: string | null;
  /** Said a line each right above the button, once the last check was answered. */
  aboveButton?: readonly string[];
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
  /** The same for the box that has the earlier OpenBot removed with the Skills left out. */
  const [skillsTicked, setSkillsTicked] = useState<string | null>(null);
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
  const skillsAgreeing = JSON.stringify([key, toConfirm.skillsLeftOut]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another move or list clears the tick.
  useEffect(() => setSkillsTicked(null), [skillsAgreeing]);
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
  // With Skills left out, what the person chose is saved each time, over an earlier choice.
  const asks =
    confirmNeeded || !!toConfirm.staysWhy || !!toConfirm.skillsLeftOut;
  // A note about more than it names: nothing is removed, and the way on is Check again.
  const unlisted =
    checked && asks && toConfirm.notes.some((note) => note.unlisted);
  // What the last check said was left out counts only while it needn't be made again.
  const settled = checked && !unlisted;
  const staysWhy = settled ? toConfirm.staysWhy : undefined;
  const skills = settled ? toConfirm.skillsLeftOut : undefined;
  const notTaken = toConfirm.skillsNotTaken ?? [];
  const numbers = settled ? (toConfirm.numbers ?? []) : [];
  const skillsChoice =
    !!skills &&
    toConfirm.skillsChoice === true &&
    !staysWhy &&
    toConfirm.sourceStays !== true;
  const withSkills = skillsChoice && skillsTicked === skillsAgreeing;
  // The earlier OpenBot stays, whatever was confirmed before: nothing here says it is removed.
  const kept = !!staysWhy || (!!skills && !withSkills);
  const confirm = () => {
    // Nothing to confirm, or Check again: the way on asks the check again and confirms nothing.
    // The notes that come back ask the person, where they must confirm.
    if (!settled || !asks) {
      onConfirmed();
      return;
    }
    setConfirming(true);
    setProblem(null);
    invoke("move_confirm", {
      key: toConfirm.key,
      without,
      ...(withSkills ? { withSkills: true } : {}),
    }).then(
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
  const removing = settled && asks;
  // Finishing keeps the earlier OpenBot (`sourceStays`, `kept`): nothing is removed, so nothing that
  // only warns of or agrees to a removal is shown, and the way on is Finish the move.
  const stays = kept || (!native && toConfirm.sourceStays === true);
  // What is said on this screen, without its sentences about a removal while there is none.
  const say = (text: string) => (kept ? withoutRemoval(text) : text);
  // What the person has of each item. A file only a copy holds counts as shown once a copy holds
  // it, and as missing once a copy failed to.
  const looks = toConfirm.notes.map((note, index) =>
    note.items.map((item, at) => {
      const look = unreadable ? "missing" : lookOf(earlier?.[index]?.[at]);
      if (look !== "inCopy" || !inCopy) return { item, look };
      return { item, look: inCopy[index]?.[at] ? "shown" : "missing" };
    }),
  );
  const held = looks.flat();
  // Whether an item's earlier text is on this screen to copy from.
  const onScreen = (index: number, at: number) => {
    const look = looks[index]?.[at]?.look;
    return look === "shown" || look === "partly";
  };
  // A note's or an item's text as this move says it (`copyFromHere`).
  const noteText = (note: MoveNote, index: number) =>
    say(
      native
        ? copyFromHere(
            note.text,
            note.items.some((_, at) => onScreen(index, at)),
            false,
          )
        : note.text,
    );
  const itemText = (item: string, shown: boolean) =>
    native
      ? copyFromHere(item, shown, true).replace(COPY_FROM_HERE, (said) =>
          say(said),
        )
      : item;
  // And while a file a copy can hold isn't saved.
  const unsaved = arrived && held.some(({ look }) => look === "inCopy");
  // What the removal goes without: each item missing or only partly shown, in the notes' order.
  const without = arrived
    ? held
        .filter(({ look }) => look === "missing" || look === "partly")
        .map(({ item }) => item)
    : [];
  const missing = without.length > 0;
  const withoutListed = named && removing && missing && !stays;
  const agreeing = JSON.stringify([key, without]);
  const agreed = stays || !missing || ticked === agreeing;
  const failure = problem ?? shown;
  const look = !named
    ? ""
    : unreadable
      ? ` ${say(saidFor(native, unreadable))}`
      : missing || held.some(({ look }) => look === "inCopy")
        ? " Below is your earlier OpenBot's text for what can be shown here: copy what you want, or choose Save a copy."
        : " Below is your earlier OpenBot's text for each thing to look at: copy what you want, or choose Save a copy.";
  // What to do, as the page's main text.
  // On the move from the earlier OpenBot (`native`), never that the earlier OpenBot stays stopped.
  const moved =
    skills || staysWhy || numbers.length > 0
      ? "The move was checked."
      : "Everything moved and was checked.";
  const lede = !checked
    ? native
      ? "The move's last check isn't settled yet, so your earlier OpenBot isn't removed. Check again to finish the move."
      : "The move's last check isn't settled yet, so your earlier OpenBot stays stopped and isn't removed. Check again to finish the move."
    : stays
      ? `${moved} ${toConfirm.released ? `${NATIVE_ROUTINES_HERE} ` : ""}${staysWhy ?? (kept ? SKILLS_KEEP : SOURCE_STAYS)}${look}`
      : toConfirm.released
        ? `${moved} ${asks ? "Your earlier OpenBot isn't removed until you confirm. " : ""}${native ? NATIVE_ROUTINES_HERE : ROUTINES_HERE}${look}`
        : native
          ? `${moved} ${asks ? NOTHING_REMOVED_UNTIL_REMOVE : "Your earlier OpenBot isn't removed until you confirm."}${look}`
          : `${moved} Your earlier OpenBot stays stopped, and isn't removed until you confirm.${look}`;
  return (
    <SetupPage
      className="move-confirm-layout"
      heading={
        stays
          ? "Before your move finishes"
          : "Before your earlier OpenBot is removed"
      }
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
          {named && removing && !stays && (
            <p className="caution">{REMOVE_GONE}</p>
          )}
          {skillsChoice && (
            <div className="remove-without">
              <label>
                <input
                  type="checkbox"
                  aria-describedby="skills-left-out"
                  checked={withSkills}
                  onChange={(event) =>
                    setSkillsTicked(
                      event.target.checked ? skillsAgreeing : null,
                    )
                  }
                />
                {REMOVE_WITH_SKILLS}
              </label>
            </div>
          )}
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
          {named && removing && !stays && (
            <p className="caution">
              {native ? NOTHING_REMOVED_UNTIL_REMOVE : NOTHING_UNTIL_REMOVE}
            </p>
          )}
          {removing && unsaved && (
            <p className="caution">
              {stays ? FINISH_WAITS_COPY : REMOVE_WAITS_COPY}
            </p>
          )}
          {unlisted && <p className="caution">{NOT_ALL_LISTED}</p>}
          {removing && beforeRemove && (
            <p className="caution">{say(beforeRemove)}</p>
          )}
          {checked &&
            aboveButton
              .map(say)
              .filter(Boolean)
              .map((line) => (
                <p key={line} className="caution">
                  {line}
                </p>
              ))}
          {toConfirm.wayBack && <p className="caution">{WAY_BACK}</p>}
          {toConfirm.noWayBack && (
            <p className="caution">{toConfirm.noWayBack}</p>
          )}
          <div className="row">
            {toConfirm.wayBack && (
              <GiveUpMove
                moveKey={key}
                disabled={confirming || saving}
                onProblem={setProblem}
              />
            )}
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
              {!checked || unlisted
                ? "Check again"
                : asks && !stays
                  ? "Remove earlier OpenBot"
                  : "Finish the move"}
            </button>
          </div>
        </>
      }
    >
      {notMoved && <StatusLine working={false}>{say(notMoved)}</StatusLine>}
      {checked && !toConfirm.released && (
        <StatusLine working={false}>{ROUTINES_WAIT}</StatusLine>
      )}
      {skills && (
        <section>
          <StatusLine working={false}>{SKILLS_LISTED}</StatusLine>
          <ul
            id="skills-left-out"
            aria-label={SKILLS_LISTED}
            className="remove-without-items"
          >
            {notTaken.map((line, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: two Skills may share a name.
              <li key={`not-taken-${at}`}>{line}</li>
            ))}
            {skills.own.map((name, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: two Skills may share a name.
              <li key={at}>{name || "A Skill without a name"}</li>
            ))}
            {skills.others > 0 && (
              <li>
                {skills.others}
                {skills.own.length + notTaken.length > 0 ? " more" : ""}
                {skills.others === 1 ? " Skill" : " Skills"}, not named here
              </li>
            )}
          </ul>
        </section>
      )}
      {numbers.length > 0 && (
        <section>
          <StatusLine working={false}>{NUMBERS_LISTED}</StatusLine>
          <ul aria-label={NUMBERS_LISTED} className="remove-without-items">
            {numbers.map((number) => (
              <li key={number.label}>{numberText(number)}</li>
            ))}
          </ul>
        </section>
      )}
      <div id="move-notes">
        {toConfirm.notes.map((note, index) =>
          !shownAt(index, note.actFirst, opened.has(NOTES)) ? null : (
            // biome-ignore lint/suspicious/noArrayIndexKey: notes come in the server's order and don't move.
            <section key={index} aria-label={noteText(note, index)}>
              <StatusLine working={false}>{noteText(note, index)}</StatusLine>
              {note.items.length > 0 && (
                <ul id={`move-note-${index}`} className="move-note-items">
                  {note.items.map((item, at) => {
                    if (!shownAt(at, note.actFirst, opened.has(index)))
                      return null;
                    const was = earlier?.[index]?.[at];
                    return (
                      // biome-ignore lint/suspicious/noArrayIndexKey: as above.
                      <li key={at}>
                        {itemText(item, onScreen(index, at))}
                        {earlier && !was ? (
                          <p className="caution">
                            {say(saidFor(native, EARLIER_NOT_SHOWN))}
                          </p>
                        ) : (
                          was &&
                          (was.text ? (
                            <pre className="earlier-text">
                              {textFor(native, was.text, say)}
                            </pre>
                          ) : was.look === "nothing" ? null : (
                            <p className="caution">
                              {say(
                                saidFor(native, was.why ?? EARLIER_NOT_SHOWN),
                              )}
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
                more={note.actFirst ? 0 : note.items.length - FIRST_SHOWN}
                open={opened.has(index)}
                controls={`move-note-${index}`}
                onToggle={() => toggle(index)}
              />
            </section>
          ),
        )}
      </div>
      <ShowAll
        total={toConfirm.notes.length}
        more={
          toConfirm.notes.filter(
            (note, index) => index >= FIRST_SHOWN && !note.actFirst,
          ).length
        }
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
              <li key={at}>{itemText(item, false)}</li>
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

/**
 * Whether the note or item at `at` is on the screen: one of the first `FIRST_SHOWN`, one the person
 * must act on first (`actFirst`, always shown in full, as the list of what the removal goes without
 * is), or every one once the person chose Show all (`open`).
 */
function shownAt(at: number, actFirst: boolean, open: boolean): boolean {
  return open || actFirst || at < FIRST_SHOWN;
}

/**
 * Under a list with `more` past the first `FIRST_SHOWN` that aren't shown until asked: how many more
 * there are and where, and the button that shows them (Show all) or goes back to the first ones
 * (Show fewer). Its own element, never an item of the list, so an item can't be read as it. What the
 * person must act on first is never behind it: those notes and their items are always shown in full,
 * so every name Remove goes on is on the screen before the person confirms, and in the saved copy.
 */
function ShowAll({
  total,
  more,
  notes = false,
  open,
  controls,
  onToggle,
}: {
  total: number;
  more: number;
  notes?: boolean;
  open: boolean;
  controls: string;
  onToggle: () => void;
}) {
  if (more <= 0) return null;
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
