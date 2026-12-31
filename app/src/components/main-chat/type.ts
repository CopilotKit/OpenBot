/*
 * THE MAIN CHAT'S TYPE, IN ONE PLACE: each part's step from the design system (docs/design-system.md),
 * with the weight the design gives it.
 */

/** `#pageHeading`: 15px at 610 on a 1.5 line; 16px on a 1.3 line on a phone. */
export const HEADING_TYPE =
  "text-heading font-[610] phone:text-heading-phone";

/** `#botDetails`, the main chat's Bot name: the heading's 610; 16px at 590 on a phone. */
export const BOT_DETAILS_TYPE =
  "font-[610] phone:text-bot-name-phone phone:font-[590]";

/** `#backMain`: 13px at 520. */
export const BACK_TYPE = "text-13 font-[520]";

/** `.driverInfo`: 14px on a 1.36 line; 13px in a column of 490px or less; 14px again on a phone. */
export const DRIVER_INFO_TYPE =
  "text-driver @max-[490px]/composer:text-driver-narrow phone:text-driver";

/** `.driverInfo`'s words in a column of 370px or less. */
export const DRIVER_INFO_NARROW_TYPE = "@max-[370px]/composer:text-driver-name";

/** `.driverInfo`'s Bot name. */
export const DRIVER_NAME_TYPE = "font-[535]";

/** `.takeOver`: 13px at 560 on a 1.25 line. */
export const TAKE_OVER_TYPE = "text-action font-[560]";

/** `.reviewRequest`: 13px at 560. */
export const REVIEW_TYPE = "text-13 font-[560]";

/** `.newInMain`: 12px on a 17px line at 520. */
export const DIVIDER_TYPE = "text-divider font-[520]";

/** `.scopeLine`: 12px on a 21px line. */
export const SCOPE_TYPE = "text-scope";
