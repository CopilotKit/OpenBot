/**
 * The message box's frame, shared by its two layouts (docs/app-guidelines.md, "The look").
 *
 * At rest it is a card that sits a little above the page: a hairline ring of `border` round it,
 * where a card has its border, and the softest shadow step (`shadow-xs`) under it. Its border is
 * kept, transparent, so the glow has a border to tint. While someone is typing in it (it has focus
 * and holds text, and the frame carries `data-typing`), it glows in the focus color: its border
 * tints, a soft ring of `ring` goes round it and a soft shadow of `ring` sits under it. Focus alone
 * is not enough: a conversation keeps the box focused from the moment it opens, and a box that
 * always glows is decoration. It is the only thing in the app that glows, drawn from `ring` alone,
 * so it has its dark value already. The glow eases in, and with reduced motion it simply appears.
 *
 * The resting shadow is `shadow-xs` and takes no opacity of its own (no `shadow-lg/5`): the glow's
 * `shadow-ring/20` is multiplied by any opacity set at rest, which would all but put it out.
 */
export const MESSAGE_BOX_FRAME =
  "rounded-xl border border-transparent bg-card shadow-xs ring-1 ring-border transition-[border-color,box-shadow] duration-150 ease-out motion-reduce:transition-none focus-within:data-typing:border-ring/60 focus-within:data-typing:ring-4 focus-within:data-typing:ring-ring/15 focus-within:data-typing:shadow-lg focus-within:data-typing:shadow-ring/20";
