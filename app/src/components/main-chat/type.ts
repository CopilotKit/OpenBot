/*
 * THE MAIN CHAT'S TYPE, IN ONE PLACE, until the design system has these steps as tokens: each one is
 * the design's size, line, spacing and weight for that part, and becomes a token's class here alone.
 */

/** `#pageHeading`: 15px at 610 on a 1.5 line; 16px on a 1.3 line on a phone. */
export const HEADING_TYPE =
  "text-[15px]/[1.5] font-[610] tracking-[-.028em] phone:text-[16px]/[1.3] phone:tracking-[-.02em]";

/** `#botDetails`, the main chat's Bot name: the heading's 610; 16px at 590 on a phone. */
export const BOT_DETAILS_TYPE =
  "font-[610] phone:text-[16px] phone:font-[590] phone:tracking-[-.022em]";

/** `#backMain`: 13px at 520. */
export const BACK_TYPE = "text-[13px] font-[520]";

/** `.driverInfo`: 14px on a 1.36 line; 13px in a column of 490px or less; 14px again on a phone. */
export const DRIVER_INFO_TYPE =
  "text-[14px]/[1.36] tracking-[-.013em] @max-[490px]/composer:text-[13px] phone:text-[14px]";

/** `.driverInfo`'s words in a column of 370px or less. */
export const DRIVER_INFO_NARROW_TYPE = "@max-[370px]/composer:text-[12.5px]";

/** `.driverInfo`'s Bot name. */
export const DRIVER_NAME_TYPE = "font-[535]";

/** `.takeOver`: 13px at 560 on a 1.25 line. */
export const TAKE_OVER_TYPE = "text-[13px]/[1.25] font-[560] tracking-[-.012em]";

/** `.reviewRequest`: 13px at 560. */
export const REVIEW_TYPE = "text-[13px] font-[560]";

/** `.newInMain`: 12px on a 17px line at 520. */
export const DIVIDER_TYPE = "text-[12px]/[17px] font-[520] tracking-[.005em]";

/** `.scopeLine`: 12px on a 21px line. */
export const SCOPE_TYPE = "text-[12px]/[21px]";
