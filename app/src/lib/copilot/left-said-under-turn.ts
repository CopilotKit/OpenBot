import { createContext } from "react";

/**
 * The call whose `left` sentence the conversation says under its last turn, as that turn's ending:
 * the server could not carry the conversation on after the person's decision on it. Its step's own
 * line gives way while the turn says it, so the sentence is said once (`ChannelChat`'s
 * `stoppedTurn`). Null everywhere else, and the step says it as before.
 */
export const LeftSaidUnderTurn = createContext<string | null>(null);
