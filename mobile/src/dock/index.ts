/**
 * The decision dock, for the conversation screen: `RequestDock` in the slot above the message box, and
 * `useDockReply` in the message box, which writes the reply to one request while the dock has one open.
 */
export { type DockReply, useDockReply } from "./dock-reply";
export { bringHeldForward, type HeldFor, heldForSent } from "./held-for";
export { RequestDock, type RequestDockProps } from "./request-dock";
