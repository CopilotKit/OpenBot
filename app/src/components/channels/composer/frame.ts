/**
 * The message box sits on the canvas with a lit top edge and light elevation. Its focus glow
 * appears once the field holds text, since new conversations focus the box on arrival.
 */
export const MESSAGE_BOX_FRAME =
  "rounded-xl border border-border border-t-border-lit bg-card shadow-xs transition-[border-color,box-shadow] duration-150 ease-out motion-reduce:transition-none focus-within:data-typing:border-ring/60 focus-within:data-typing:ring-2 focus-within:data-typing:ring-ring/25";

/**
 * THE MESSAGE BOX'S CONTROLS ROW GIVES WAY IN ONE PLACE: THE NAMES. A row is as wide as the box and
 * its controls are not: a long model name beside the approvals pushed Send out through the box's
 * edge on a phone. So the Bot's and the model's names are cut to what is left, and every other
 * control (attach, approvals, the microphone, Send) keeps its size.
 *
 * `CONTROLS_ROW` is the row, and the container the rest measures. `NAMED_CONTROL` is a control that
 * shows a name: it shrinks to its mark and chevron, no further. In a row under 18rem (a phone 320px
 * wide, or larger text on a wider one) even those don't fit beside each other, so there
 * `CONTROL_CHEVRON` goes and the marks are left; each control keeps its name for a screen reader.
 */
export const CONTROLS_ROW =
  "@container/composer-row flex items-center justify-between gap-2";
export const NAMED_CONTROL = "min-w-14 shrink @max-2xs/composer-row:min-w-8";
export const CONTROL_CHEVRON = "size-3.5 shrink-0 @max-2xs/composer-row:hidden";
