/**
 * THE CONNECTORS PAGE, as every text names it: by its name and its address, never by where it sits. Today's design
 * lists Connectors in the sidebar and the new design lists it in Settings, so "Connectors in the sidebar" was wrong
 * the day the new design shipped. A text that can carry a link links the words; one that can't (a toast, a model's
 * tool result) says them, and gives the address where it gives addresses.
 *
 * It imports nothing, so a copy elsewhere is this file word for word.
 */

/** The Connectors page's address, the same in both designs. */
export const CONNECTORS_PAGE_PATH = "/connections";

/** The words a sentence names it by: "Add accounts on the Connectors page." */
export const CONNECTORS_PAGE = "the Connectors page";

/** The part of those words a link covers. */
export const CONNECTORS_PAGE_LINK = "Connectors page";

/**
 * Text that names Connectors (or its old names, Apps and Connections) as being somewhere on the screen: the sidebar,
 * which only one design has. The guards in both repositories fail on it.
 */
export const NAMES_CONNECTORS_PLACE =
  /(connectors|apps|connections)[^.;]{0,60}?\b(in|from|under|on) the sidebar/gi;
