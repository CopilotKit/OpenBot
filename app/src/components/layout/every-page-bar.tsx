import {
  type ComponentType,
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useLayoutEffect,
  useState,
} from "react";

/**
 * A BAR ON EVERY PAGE BEHIND SIGN-IN, FROM ONE PLACE, AND NEVER TWICE.
 *
 * A frame that fills the window (the app's, Admin's, Settings', each skin's) draws the bar in its own
 * column with `InFrame`, so it sits above the page without pushing the frame off the bottom of the
 * window. Every other page (onboarding, the terms, a page drawn without a frame, one added tomorrow)
 * gets it from `Layer`, above itself. So no page can leave it out, and none draws it twice.
 *
 * A bar drawn by each frame alone leaves out every page outside those frames:
 * `app/tests/support-session-every-page.test.tsx` and the billing walks
 * (`app/tests/billing-every-page*.test.tsx`) walk every route in both designs, through one walk
 * (`app/tests/every-page-walk.tsx`).
 */
export function everyPageBar(Bar: ComponentType): {
  Layer: (props: { children: ReactNode }) => ReactNode;
  InFrame: () => ReactNode;
} {
  /** Tells the layer a frame drew the bar in its own column (true), or stopped drawing it (false). */
  const Placed = createContext<((placed: boolean) => void) | null>(null);

  function Layer({ children }: { children: ReactNode }) {
    const [placed, setPlaced] = useState(0);
    const place = useCallback(
      (on: boolean) => setPlaced((count) => count + (on ? 1 : -1)),
      [],
    );
    return (
      <Placed.Provider value={place}>
        {placed === 0 ? <Bar /> : null}
        {children}
      </Placed.Provider>
    );
  }

  function InFrame() {
    const place = useContext(Placed);
    // Drawn here, in this frame's own column: the bar over every page stands down.
    useLayoutEffect(() => {
      if (!place) return;
      place(true);
      return () => place(false);
    }, [place]);
    return <Bar />;
  }

  return { Layer, InFrame };
}
