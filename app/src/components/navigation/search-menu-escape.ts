/**
 * Set while the new design's search menu is open: Escape closes its filters before the menu. Its own
 * module, so the palette reads it without importing the menu, which it loads only when it opens.
 */
export const searchMenuEscape: { current: (() => boolean) | null } = {
  current: null,
};
