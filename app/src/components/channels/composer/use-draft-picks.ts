import { useState } from "react";
import { type DraftPicks, keepDraftPicks, readDraftPicks } from "./saved-draft";

/** One pick kept with its message, and the way to change it, for a hook that would hold it itself. */
export type KeptPick<T> = readonly [
  pick: T | undefined,
  keep: (pick: T | undefined) => void,
];

/**
 * The picks of the box `draftKey`, kept with its unsent message (`DraftPicks`): as they were left
 * when the box opens, and kept on every change. Another box's picks when the name changes, as Home's
 * does for each Bot it is opened with.
 */
export function useDraftPicks(draftKey: string) {
  const [held, setHeld] = useState(() => ({
    draftKey,
    picks: readDraftPicks(draftKey),
  }));
  let { picks } = held;
  if (held.draftKey !== draftKey) {
    picks = readDraftPicks(draftKey);
    setHeld({ draftKey, picks });
  }
  return <Name extends keyof DraftPicks>(
    name: Name,
  ): KeptPick<NonNullable<DraftPicks[Name]>> => [
    picks[name] as NonNullable<DraftPicks[Name]> | undefined,
    (pick) => {
      const change = { [name]: pick } as DraftPicks;
      keepDraftPicks(draftKey, change);
      setHeld((now) =>
        now.draftKey === draftKey
          ? { draftKey, picks: { ...now.picks, ...change } }
          : now,
      );
    },
  ];
}
