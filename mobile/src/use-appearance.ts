/**
 * The phone's appearance (./appearance.ts), kept in its secure store and drawn through Uniwind. `Uniwind.setTheme`
 * sets the classes' theme and React Native's colour scheme (`Appearance.setColorScheme`), so the native chrome (the
 * headers, the tab bar, sheets, pickers, the keyboard) and everything that reads `useColorScheme` follow it, and
 * "system" hands both back to the phone's own setting.
 *
 * Read and drawn as this file loads, which the app's root layout does first, so the first frame is already in it.
 */
import * as SecureStore from "expo-secure-store";
import { useEffect, useSyncExternalStore } from "react";
import { Uniwind } from "uniwind";
import {
  APPEARANCE_KEY,
  type AppearanceChoice,
  createAppearance,
} from "./appearance";
import { queries } from "./queries";
import { redesignOffered } from "./redesign";
import { useLoad } from "./use-load";

export const appearance = createAppearance({
  read: () => SecureStore.getItem(APPEARANCE_KEY),
  write: (value) =>
    SecureStore.setItemAsync(APPEARANCE_KEY, value, {
      // Readable whenever the app can start, the phone locked again or not.
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK,
    }),
  forget: () => SecureStore.deleteItemAsync(APPEARANCE_KEY),
  draw: (choice) => Uniwind.setTheme(choice),
});

/** The person's choice, and choosing: drawn at once and kept. A choice that couldn't be kept is still drawn. */
export function useAppearance(): [
  AppearanceChoice,
  (next: AppearanceChoice) => void,
] {
  const choice = useSyncExternalStore(appearance.subscribe, appearance.choice);
  return [choice, (next) => void appearance.choose(next).catch(() => {})];
}

/**
 * Draws the choice only where this OpenBot offers the new design, from the answer the phone already holds; the root
 * layout calls it once. Signed out, or before the answer, the kept choice stays drawn.
 */
export function useAppearanceOffered(signedIn: boolean) {
  const deployment = useLoad(queries.deployment(), signedIn);
  const offered = deployment.data
    ? redesignOffered(deployment.data)
    : undefined;
  useEffect(() => appearance.offered(offered), [offered]);
}
