import { useCopilotKit } from "@copilotkit/react-core/v2";
import { useGenerativeUIRuntime } from "@copilotkit/react-core/v2/generative-ui/native";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useRef,
} from "react";

/** What a new conversation's first run is built from (`buildFirstRun`): the page's CopilotKit. */
export type FirstRunSource = {
  copilotkit: ReturnType<typeof useCopilotKit>["copilotkit"];
  ui: ReturnType<typeof useGenerativeUIRuntime>;
};

const Source = createContext<(() => FirstRunSource) | null>(null);

/**
 * Lets a conversation be started with its first run (`useStartChannel`) from anywhere under the
 * app's CopilotKit provider. Read when the run is built, never subscribed to: what starts a
 * conversation (Home, a new conversation) does not draw again when the runtime's connection or
 * headers change, as `useCopilotKit` would make it.
 */
export function FirstRunSourceProvider({ children }: { children: ReactNode }) {
  const { copilotkit } = useCopilotKit();
  const ui = useGenerativeUIRuntime();
  const latest = useRef<FirstRunSource>({ copilotkit, ui });
  latest.current = { copilotkit, ui };
  const read = useCallback(() => latest.current, []);
  return <Source.Provider value={read}>{children}</Source.Provider>;
}

/** The first run's source, or null outside the app's provider: the screen then sends its own. */
export function useFirstRunSource(): (() => FirstRunSource) | null {
  return useContext(Source);
}
