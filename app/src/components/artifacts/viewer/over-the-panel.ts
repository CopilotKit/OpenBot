/**
 * The backdrop class every dialog the artifact viewer opens passes as `overlayClassName`.
 *
 * On a narrow window the viewer sits in the detail panel's sheet, which is a dialog itself, and Base
 * UI draws no backdrop for a dialog inside another. The dialog then floated over the artifact with
 * nothing dimming it. Passing an overlay class, even this empty one, forces the backdrop to be
 * drawn, and adds nothing to it: the same faint dim and blur as every other dialog in the app, as
 * the same dialog has beside the conversation in a wide window.
 */
export const OVER_THE_PANEL = "";
