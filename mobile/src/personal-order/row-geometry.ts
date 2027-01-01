/**
 * Where the Bots tab's rows sit across the page, in the design's phone values (prototype.html's phone Bots page: the
 * page's body is inset 4 at the top and 8 at each side; a Bot's row is its 44 grip, its 34 orb, its name, and its 44
 * Subthreads button; a loose Bot after a group sits 13 lower under a rule inset 9).
 *
 * One rule for every row: the grip's place is kept whether or not the grip shows (an older server, a search), so every
 * orb in the list starts at the same place, as the design draws every row with its grip.
 */
/** The page's side inset. */
export const GUTTER = 8;
export const LIST_TOP = 4;
export const HIT = 44;
export const ORB = 34;
export const ROW_MIN = 70;
export const AFTER_GROUP = 13;
export const RULE_INSET = 9;
