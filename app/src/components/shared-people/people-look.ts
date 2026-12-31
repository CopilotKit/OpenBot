/**
 * How the new design draws who is in a shared conversation: the people panel, its form dialogs and
 * pickers, the faces of people, and the "N people · M Bots" line. Sizes, gaps and type are the
 * design's measured values (.groupMember, .personFace, .groupPicker, .contextLine and the form
 * dialog); colours, corners and shadows are its tokens; `phone:` and `tap:` are its small screen and
 * its 44px targets. Every one of these is drawn only under the new design.
 *
 * These are written on our own elements as they are, never merged through `cn()`, except the few
 * that restyle a primitive (the dialog and its title): those carry `!` where `cn()` would drop the
 * design's size or shadow beside the primitive's own (A8-CN-WORKAROUND).
 */

/** A person's initials in a 25px circle. */
export const FACE =
  "inline-flex size-[25px] flex-none items-center justify-center rounded-full bg-accent text-10 leading-none font-[550] tracking-normal text-muted-foreground";

/** The panel's opening line. */
export const COPY = "mx-2.5 mt-2 mb-3.5 text-muted-foreground phone:text-16";

/** People, Bots. The first sits closer to the line above it. */
export const SUBHEAD =
  "mt-6 mb-[5px] text-12 font-[530] tracking-normal text-muted-foreground";
export const FIRST_SUBHEAD =
  "mt-[9px] mb-[5px] text-12 font-[530] tracking-normal text-muted-foreground";

export const LIST = "m-0 list-none p-0";

/** One person or Bot, ruled from the one above it. */
export const MEMBER =
  "flex min-h-[50px] min-w-0 items-center gap-2.5 border-border border-t py-[5px] pr-1.5 pl-2.5 text-14 first:border-t-0";
/** A Bot whose whole row mentions it: the row brings its own padding. */
export const MEMBER_WITH_ROW =
  "flex min-h-[50px] min-w-0 items-center gap-2.5 border-border border-t pr-1.5 text-14 first:border-t-0";
export const WHO = "min-w-0 flex-1 wrap-anywhere";
export const NAME = "text-14 font-[555] text-foreground phone:text-15";
export const SMALL = "block text-12 text-muted-foreground phone:text-13";

/** A row that does something: Add someone, Add a Bot, a Bot to mention. */
export const ROW =
  "flex min-h-[42px] w-full min-w-0 flex-1 items-center justify-start gap-3 rounded-md px-2.5 py-[11px] text-left text-13.5 text-foreground enabled:hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 tap:min-h-11 [&>svg]:size-[17px] [&>svg]:flex-none [&>svg]:text-muted-foreground";
export const ROW_TEXT = "block min-w-0 flex-1";
export const ROW_LABEL = "block truncate font-[510] leading-normal";
export const ROW_BOT =
  "block text-14 font-[550] leading-normal wrap-anywhere phone:text-15";
export const ROW_NOTE =
  "mt-0.5 block truncate text-12 font-[420] not-italic leading-normal text-muted-foreground phone:text-13";

const ACT_SHAPE =
  "inline-flex flex-none items-center gap-[7px] rounded-md border border-border px-[11px] py-[7px] text-13 font-[510] hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 tap:min-h-11 tap:text-14";
/** Make owner: the design's bordered action. */
export const ACT = `${ACT_SHAPE} text-muted-foreground hover:text-foreground`;
/** Leave: the same, in the alert colour. */
export const LEAVE = `${ACT_SHAPE} text-destructive`;

/** Remove: the quiet 32px icon button, 44px under a finger. */
export const GLYPH =
  "inline-flex size-8 flex-none items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 tap:size-11 [&_svg]:size-4 tap:[&_svg]:size-[19px]";

/** A line under the list: what was just done, why Add is off. */
export const NOTE = "mx-2.5 mt-1 text-12 text-muted-foreground";
export const NOTE_ALERT = "mx-2.5 mt-1 text-12 text-destructive";

/**
 * The form dialog: 430 wide, its glass and shadow, a sheet from the bottom edge on a phone.
 * `shadow-dialog!`: A8-CN-WORKAROUND, `cn()` reads it as a shadow colour and keeps the primitive's.
 */
export const DIALOG =
  "max-w-[430px] gap-0 rounded-lg bg-glass-base px-[21px] pt-0 pb-5 shadow-dialog! backdrop-blur-[28px] backdrop-saturate-125 phone:top-auto phone:bottom-0 phone:left-0 phone:w-full phone:max-w-none phone:translate-x-0 phone:translate-y-0 phone:rounded-b-none phone:pb-3";
export const DIALOG_HEADER = "min-h-14 justify-center gap-0 pr-0";
/** `text-15!` and `font-[610]!`: A8-CN-WORKAROUND, beside the primitive's text-base and font-medium. */
export const DIALOG_TITLE = "text-15! font-[610]! tracking-[-0.035em]";
/** `text-14!`: A8-CN-WORKAROUND, beside the primitive's text-sm. */
export const DIALOG_TEXT = "mt-1 mb-3 text-14! leading-[1.55]";
export const DIALOG_FOOTER = "mt-[18px] justify-end gap-2";
export const DIALOG_BUTTON = "tap:min-h-11";
export const DIALOG_NOTE = "text-13 text-muted-foreground";
export const DIALOG_ALERT = "text-13 text-destructive";

/** A picker: a face, a name and a tickbox per row, the ticked ones filled. */
export const PICKER =
  "-mx-[7px] mt-2.5 mb-3.5 max-h-[min(48dvh,365px)] overflow-auto overscroll-contain pb-1";
export const PICK =
  "flex min-h-12 min-w-0 cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-[5px] text-14 hover:bg-accent has-[[data-checked]]:bg-accent has-[[data-disabled]]:cursor-not-allowed has-[[data-disabled]]:bg-transparent phone:min-h-[52px] phone:text-15";
export const PICK_TEXT = "min-w-0 flex-1 wrap-anywhere";
export const PICK_NOTE = "block text-12 text-muted-foreground";
export const PICK_BOX = "ml-auto size-[17px] flex-none";

/** "N people · M Bots" at the top of a shared transcript. */
export const CONTEXT_LINE =
  "-mt-2.5 mb-5 flex flex-wrap items-center justify-center gap-1";
export const CONTEXT_BUTTON =
  "inline-flex items-center gap-[7px] rounded-md px-[7px] py-[5px] text-12 leading-[17px] font-[450] text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring tap:min-h-11 [&_svg]:size-4";
