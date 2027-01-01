/**
 * The words for the people the plan names, kept apart from the rest of the plan's words so a card a
 * Bot draws (the settings cards' own bundle) can say them without the app's queries.
 */

/** The section on the Organization page that lists the members waiting on a card, for an admin. */
export const HELD_BACK_SECTION = {
  title: "Can't run Bots",
  description:
    "These members have used their free Bot runs. Add a card to keep their Bots running.",
  descriptionPastDue:
    "These members' Bots can't run until the card is updated.",
} as const;

/** The section on the Organization page that names who can add the card, for a member who waits. */
export const ASK_SECTION = {
  title: "Who can add a card",
  description:
    "Your Bots can't run until one of them adds a card. Write to them to ask.",
  descriptionPastDue:
    "Your Bots can't run until one of them updates the card. Write to them to ask.",
} as const;
