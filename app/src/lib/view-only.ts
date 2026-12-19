/**
 * A control that changes only what the person sees, never the conversation: a table's Copy,
 * Download and Full screen, a picture's Open, and the full-screen view or lightbox each opens.
 *
 * A read-only conversation (its stored copy, drawn while the join replays it) holds every press in
 * its rows, so that nothing in it adds a turn (`holdPress` in chat-transcript.tsx). That hold also
 * took these: Full screen on a table did nothing at all (reported 2026-12-10). A press inside one of
 * these goes through, in a read-only row as anywhere else.
 *
 * Spread `VIEW_ONLY` on the control or on the box that holds such controls, and on the view it opens
 * when that is drawn somewhere else (a portal).
 */
export const VIEW_ONLY = { "data-view-only": "" } as const;

/**
 * Ours, and the parts of Streamdown's own drawing that only show, copy or save: a code block's and a
 * diagram's buttons, a diagram's full-screen view, and a picture's Download.
 */
const VIEW_ONLY_SELECTOR = [
  "[data-view-only]",
  '[data-streamdown="code-block-actions"]',
  '[data-streamdown="mermaid-block-actions"]',
  '[data-streamdown="mermaid-fullscreen"]',
  '[data-streamdown="table-fullscreen"]',
  '[data-streamdown="image-wrapper"] button',
].join(", ");

/** Whether a press on `target` only changes what the person sees. */
export function isViewOnly(target: EventTarget | null): boolean {
  return (
    target instanceof Element && target.closest(VIEW_ONLY_SELECTOR) !== null
  );
}
