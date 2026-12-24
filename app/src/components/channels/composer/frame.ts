/**
 * The message box sits on the canvas with a lit top edge and light elevation. Its focus glow
 * appears once the field holds text, since new conversations focus the box on arrival.
 */
export const MESSAGE_BOX_FRAME =
  "rounded-xl border border-border border-t-border-lit bg-card shadow-xs transition-[border-color,box-shadow] duration-150 ease-out motion-reduce:transition-none focus-within:data-typing:border-ring/60 focus-within:data-typing:ring-2 focus-within:data-typing:ring-ring/25";
