/**
 * A shared conversation's two columns in the new design (the design's `team` scene): the transcript
 * 688px wide and the message box 896px, each centred, at a computer; on a phone the transcript
 * stands 18px off each edge (at most 660px) and the box 12px.
 *
 * A `.tsx` file so the real-browser tests' stylesheet, built from the classes in every `.tsx` file
 * under `components`, has them.
 */
export const SHARED_TRANSCRIPT_COLUMN =
  "mx-auto w-full max-w-[720px] px-4 phone:max-w-[696px] phone:px-[18px]";

/** The message box's column: 896px inside a 16px inset, 12px a side on a phone. */
export const SHARED_COMPOSER_COLUMN = "max-w-[928px] phone:px-3";
