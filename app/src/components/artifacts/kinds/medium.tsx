import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
} from "react";
import { useReadiness } from "@/artifact-print/readiness";

/**
 * Where an artifact is drawn: on screen in the app, or on paper by the export's print page
 * (`artifact-print.html`), which draws every kind with these same renderers.
 *
 * On paper a renderer draws what a file can hold: no controls to press, nothing fetched from the
 * web (a picture from the web is its placeholder), every row of a table, and a slide whose content
 * runs long drawn smaller rather than cut off. Work that finishes after the first render (a
 * diagram, a slide fitting its text) holds the page open (`usePrintWork`), so the print page says
 * it is ready only once everything has drawn.
 */
export type ArtifactMedium = "screen" | "print";

export const ArtifactMediumContext = createContext<ArtifactMedium>("screen");

export function useArtifactMedium(): ArtifactMedium {
  return useContext(ArtifactMediumContext);
}

/**
 * Hold the print page open while `pending` is true. On screen, nothing: the app has no page to
 * hold.
 */
export function usePrintHold(pending: boolean) {
  const readiness = useReadiness();
  const medium = useArtifactMedium();
  const release = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (medium !== "print") return;
    if (pending && !release.current) release.current = readiness.hold();
    if (!pending && release.current) {
      release.current();
      release.current = null;
    }
  }, [medium, pending, readiness]);
  useEffect(
    () => () => {
      release.current?.();
      release.current = null;
    },
    [],
  );
}

/** Fail the print page with `sentence`, a plain sentence the export reports. On screen, nothing. */
export function usePrintFailure(): (sentence: string) => void {
  const readiness = useReadiness();
  const medium = useArtifactMedium();
  return useCallback(
    (sentence: string) => {
      if (medium === "print") readiness.fail(sentence);
    },
    [medium, readiness],
  );
}
