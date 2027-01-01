import type { ReactNode } from "react";
import { useColorScheme } from "react-native";
import { ScopedVariables } from "uniwind";
import { redesignGround } from "./redesign-colors";
import { useRedesign } from "./use-redesign";

/**
 * The new design's page ground over the whole app (./redesign-colors.ts `redesignGround`): one place, so no screen sets
 * its own. Uniwind's ScopedVariables puts the palette's background over the scheme's for everything inside, classes and
 * `useCSSVariable` alike. Always drawn, with nothing in it where the new design is off, so turning it on (when the
 * server's answer arrives) never mounts the app again.
 */
export function RedesignGround({ children }: { children: ReactNode }) {
  const on = useRedesign().on;
  const scheme = useColorScheme();
  return (
    <ScopedVariables variables={redesignGround(on, scheme)}>
      {children}
    </ScopedVariables>
  );
}
