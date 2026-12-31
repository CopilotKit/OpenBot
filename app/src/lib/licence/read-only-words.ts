/*
 * What stands in place of when a Bot works next while OpenBot is read-only for want of a payment.
 *
 * Nothing starts by itself then, and the time the server holds is no promise: it either goes on moving
 * past runs that are refused, or stands still and falls into the past. So every row, page and card that
 * says when something runs, looks or wakes asks `useReadOnly` first and says one of these. The person's
 * own switches keep what they are set to, and the words go back by themselves once somebody has paid.
 *
 * `tests/next-run-while-read-only.test.ts` holds every reader of a next time to this.
 */

/** In place of a row's state and next time: "Off while OpenBot is read-only · Weekdays at 9:00 AM". */
export const OFF_WHILE_READ_ONLY = "Off while OpenBot is read-only";

/** In place of a next time beside its own label ("Next run"). */
export const NOT_WHILE_READ_ONLY = "Not while OpenBot is read-only";
