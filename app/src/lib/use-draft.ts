import { useState } from "react";
import { changedFields, sameValue } from "@/lib/changed-fields";

/**
 * A form's answers over a record that may change while it is open: in another tab, by a Bot, or by
 * a refetch. What a save sends is `changes`: only the fields the person changed, compared with the
 * record as it is now (changed-fields.ts). A field they left alone follows the record, so a newer
 * value saved elsewhere shows here and is never sent back over itself. A field they changed keeps
 * what they typed.
 *
 * `live` is the record's editable fields as the page reads them now. After a save, the record read
 * back is the new `live`, and `changes` is empty again.
 */
export function useDraft<T extends object>(live: T) {
  const [state, setState] = useState(() => ({ opened: live, draft: live }));
  let { opened, draft } = state;
  // The record changed since this render last saw it: what the person left alone takes the new value.
  if (!sameValue(opened, live)) {
    const followed = { ...draft };
    for (const name of Object.keys(live) as (keyof T)[])
      if (sameValue(draft[name], opened[name])) followed[name] = live[name];
    opened = live;
    draft = followed;
    setState({ opened, draft });
  }
  const changes = changedFields(opened, draft);
  return {
    /** What the form shows. */
    values: draft,
    /** Set one answer. */
    set<K extends keyof T>(name: K, value: T[K]) {
      setState((now) => ({ ...now, draft: { ...now.draft, [name]: value } }));
    },
    /** What a save sends: only the fields changed. */
    changes,
    /** Whether there is anything to save. */
    changed: Object.keys(changes).length > 0,
    /** Put every answer back to what the record says now. */
    discard() {
      setState({ opened: live, draft: live });
    },
  };
}
