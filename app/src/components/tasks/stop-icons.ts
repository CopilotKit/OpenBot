import {
  IconPlayerPauseCircle,
  IconPlayerStopCircle,
  WorkIcon,
} from "@/components/icons";

/*
 * The icons a stopped task's status is drawn with, in one place for its card, its row, its line in
 * the conversation and the links to its thread, so every one of them says a stop alike.
 *
 * Never the plain stop square: in a status tile it read as an empty checkbox (found in the product,
 * 2026-12-09), on OpenBot's own note and then on the task's card. The square is for a Stop button,
 * beside its word.
 */

/** A task the person stopped: ended, by their choice. */
export const STOPPED_BY_YOU_ICON = IconPlayerStopCircle;

/**
 * A task OpenBot stopped before its Bot finished: paused until a reply in its thread carries it on,
 * which the person's own stop never does.
 */
export const STOPPED_BY_OPENBOT_ICON = IconPlayerPauseCircle;

/**
 * A task the person took over and hasn't handed back: held, never stopped. The glyph of the Take over
 * that held it (`WorkIcon.takeOver`), so its status says whose turn it is.
 */
export const HELD_BY_YOU_ICON = WorkIcon.takeOver;
