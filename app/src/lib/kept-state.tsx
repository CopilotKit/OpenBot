import type * as React from "react";
import {
  createContext,
  type SetStateAction,
  useCallback,
  useContext,
  useMemo,
  useState,
} from "react";

/**
 * STATE A SIDEBAR PANEL KEEPS THROUGH THE SIDEBAR'S OWN CHANGES OF SHAPE: which Bot is open, what
 * each search box says.
 *
 * The sidebar draws its panels in one place in a wide window and in a sheet in a narrow one
 * (components/ui/sidebar.tsx), and the sheet holds nothing while it is shut. React keeps a
 * component's state only while it stays at the same place in the tree, so every change of shape
 * made the panels anew: narrowing the window and widening it again closed the Bot the person had
 * open, and emptied the searches. Held here, above the sidebar (`AppSidebar`), it lasts as long as
 * the app does, and the panel finds it as it was left. Never stored: a reload starts afresh.
 *
 * Outside a `KeptStateProvider` (a panel drawn on its own) it is the component's own state.
 */
type Kept = {
  values: ReadonlyMap<string, unknown>;
  set: (key: string, value: SetStateAction<unknown>, initial: unknown) => void;
};

const KeptState = createContext<Kept | null>(null);

export function KeptStateProvider({ children }: { children: React.ReactNode }) {
  const [values, setValues] = useState<ReadonlyMap<string, unknown>>(
    () => new Map(),
  );
  const set = useCallback<Kept["set"]>((key, value, initial) => {
    setValues((now) => {
      const before = now.has(key) ? now.get(key) : initial;
      const after =
        typeof value === "function"
          ? (value as (previous: unknown) => unknown)(before)
          : value;
      if (Object.is(before, after) && now.has(key)) return now;
      const next = new Map(now);
      next.set(key, after);
      return next;
    });
  }, []);
  const kept = useMemo(() => ({ values, set }), [values, set]);
  return <KeptState.Provider value={kept}>{children}</KeptState.Provider>;
}

/** `useState`, kept by `key` above the sidebar while there is a `KeptStateProvider`. */
export function useKeptState<T>(
  key: string,
  initial: T,
): [T, (value: SetStateAction<T>) => void] {
  const kept = useContext(KeptState);
  const [own, setOwn] = useState<T>(initial);
  const set = kept?.set;
  const setKept = useCallback(
    (value: SetStateAction<T>) =>
      set?.(key, value as SetStateAction<unknown>, initial),
    [set, key, initial],
  );
  if (!kept) return [own, setOwn];
  return [
    (kept.values.has(key) ? kept.values.get(key) : initial) as T,
    setKept,
  ];
}
