/**
 * A scrolling box says there is more beyond an edge: `data-more-above` while it is scrolled down from
 * its top, `data-more-below` while more lies under its bottom edge, neither when it fits. Its CSS fades
 * that edge out (the design's `--edge-mask`, as the Bot rail does), so a list cut mid-row reads as one
 * that goes on, the way iOS and Claude fade a scroll edge. Nothing is painted over what is behind it.
 *
 * A callback ref: `<div ref={edgeFades}>`. It follows scrolling, the box's own size and its content's,
 * and returns its cleanup, as React 19 takes one from a ref.
 */
export function edgeFades(box: HTMLElement | null): (() => void) | undefined {
  if (!box) return;
  const edges = () => {
    box.toggleAttribute("data-more-above", box.scrollTop > 1);
    box.toggleAttribute(
      "data-more-below",
      box.scrollHeight - box.clientHeight - box.scrollTop > 1,
    );
  };
  const sizes = new ResizeObserver(edges);
  const follow = () => {
    sizes.disconnect();
    sizes.observe(box);
    for (const child of box.children) sizes.observe(child);
    edges();
  };
  follow();
  box.addEventListener("scroll", edges, { passive: true });
  const changes = new MutationObserver(follow);
  changes.observe(box, { childList: true });
  return () => {
    sizes.disconnect();
    changes.disconnect();
    box.removeEventListener("scroll", edges);
    box.removeAttribute("data-more-above");
    box.removeAttribute("data-more-below");
  };
}
