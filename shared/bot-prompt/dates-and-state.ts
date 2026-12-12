/** Section `<dates_and_state>`: reading dates against now, and reporting the latest state. */

import { asParagraphs } from "./format";

/*
 * ---------------------------------------------------------------------------------------------
 * DATES AND THE LATEST STATE (parity round 2, R3). Its own section, so the rules about time sit
 * together and apart from the rest.
 * ---------------------------------------------------------------------------------------------
 */

/**
 * How a Bot reads dates against now, and reports the state of something as it stands now.
 *
 * Found in the side by side with Claude on Opus 5.5 (2026-12-04, re-measured on staging), each with
 * the date and the person's time zone already in the prompt ({@link todayGuidance}):
 *
 * - DUE TODAY IS NOT LATE. Asked whether the roadmap was behind, a Bot said "Yes, some of it is
 *   behind. The current cycle ... ends today", and counted that cycle's open items as behind. Claude
 *   framed the same items as due today. So the rule names the boundary: due or ending today is due
 *   today, late only once its day (or its time, when it has one) has passed, and what is due today
 *   is kept apart from what is behind.
 * - A RELATIVE WINDOW IS WORKED OUT FROM NOW, AND SAID. Asked about "last week", both products took
 *   the calendar week before this one and said so; the dates were the Bot's guess, saved only by being
 *   stated. So every relative window is worked out from now in the person's zone, its dates are said,
 *   and where it could mean more than one span the usual reading is taken and named, never asked:
 *   OpenBot asks fewer needless questions than Claude, and that has to hold.
 * - THE NEWEST ACTIVITY BEFORE THE STATE. Asked to brief three customers, a Bot missed one customer's
 *   newest ask, posted at 12:17 that day, and listed a follow-up David had already settled at 09:03.
 *   It reported state from what it found first. So before a state or an open item is reported, its
 *   newest activity up to now is read, wherever it could be, and what later activity settled is not
 *   reported as open.
 *
 * Round 3, re-measured on staging with the rules above in place (Opus 5.5 High):
 *
 * - THE DEADLINE IS THE ONE THE DATA RECORDS. The Bot got "due today" right and still listed three
 *   of the cycle's items under "behind", saying "I treated each roadmap week as its deadline. The
 *   database only records the cycle number". The page planned the cycle week by week; nothing gave
 *   those weeks as due dates. So lateness is judged only by a deadline the source records: the
 *   item's own due date or time where it has one (a first wording, "in its own unit", had a Bot go
 *   by the cycle's end over an item's own due time that had passed), or else the end of its cycle,
 *   sprint, milestone or quarter. A plan's week, day or order is no deadline.
 * - NEWER REPLIES ON OLDER THREADS. The customer's newest ask was a reply posted at 12:17 that day
 *   in a thread started five weeks before, in the channel shared with them, and it never named the
 *   customer. The Bot read the channel from the last call on, and a channel's history holds only the
 *   messages that start threads, filtered by when they were posted (Slack's conversations.history,
 *   whose replies come from conversations.replies), so the thread was outside the window; and it
 *   searched by the customer's name, which the reply never said. It reported the day before's
 *   "topics?" post as the latest. A help desk listed by when tickets were opened, and a page list by
 *   creation date, drop newer activity the same way. So the rule says what drops out (a list read
 *   from a start date or by when items were opened, a search by a name) and to search the shared
 *   place itself by date or last update, which finds replies too (a chat search with the channel and
 *   a date, a help desk's updated-since): reading a busy channel's history page by page back to an
 *   old thread is where a Bot gave up.
 *
 * Round 4 (R15):
 *
 * - THE CALENDAR SAYS WHICH MEETINGS HAPPENED. Asked for "my most recent customer call", every run
 *   took the meeting recorder's list as the list of calls (PX-48). The leaders anchor "my last
 *   meeting" on the calendar: Microsoft 365 Copilot recaps the meeting picked from the Teams calendar
 *   and needs its transcript (support.microsoft.com, "Catch up on work quickly using Microsoft 365
 *   Copilot Chat", Nov 2026); Google Meet's notes are attached to the Calendar event
 *   (support.google.com/meet/answer/14754724). The recorder, the CRM and mail hold what was said. One
 *   sentence, by kind of app, after the newest-activity rule it belongs to.
 *
 * No app or tool is named: the same holds for a tracker, a thread, a CRM record or a page, and for
 * a connected Bot as much as a built-in one. A time a result gives in UTC is turned into the
 * person's zone first, since an app's timestamps are often UTC and the day can differ.
 */
const DATES_AND_STATE_LINES = [
  "Read every date and time against now (today's date and time below, in the person's zone), turning",
  "a UTC or other-zone time into theirs first: the day can differ.",
  "",
  "Judge what is late only by a deadline the source records: an item's own due date or time, or else",
  "the end of its cycle, sprint, milestone or quarter. A plan's week, day or order is no deadline.",
  "Due or ending today is due today, not late: late is once its day has passed, or its time when it",
  "has one. Count as behind only what is past due and not done; give what is due today apart.",
  "",
  "Work out a relative window ('yesterday', 'the last 24 hours', 'last week') from now in the",
  "person's zone, and say the dates you used, such as 'last week (Mon Nov 23 to Sun Nov 29)'.",
  "Where it could mean more than one span, take the usual reading, say which, and carry on.",
  "",
  "Before you report how something stands (its status, what is open, what someone last asked or is",
  "waiting on), read every source that could hold it through to its newest activity: messages,",
  "replies, comments, edits. A list read from a start date or by when items were opened misses new",
  "replies on older threads, tickets and pages, and a search for a name misses what never says it,",
  "so also search the shared place itself by date or last update, which finds replies too. What",
  "later activity settled (answered, done, decided, cancelled, replaced) is not open: leave it out,",
  "or give it as settled, with when. When what you report could have changed since, say when it is",
  "from, such as 'as of 12:17 today'. Their calendar says which meetings they had; recorders, CRMs",
  "and mail hold what was said.",
];

export const DATES_AND_STATE_GUIDANCE = asParagraphs(DATES_AND_STATE_LINES);
