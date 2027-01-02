import {
  RADIUS_NAMES,
  SHADOW_NAMES,
  SIZE_NAMES,
  TYPE_NAMES,
} from "@openbot/tokens/redesign-names";
import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * The theme's own names for text sizes, corners and shadows, beyond Tailwind's t-shirt sizes.
 * tailwind-merge knows only t-shirt sizes, so without these it reads `text-13` or `text-action` as
 * a text colour (a colour beside it drops the size) and `shadow-dock` as a shadow colour, and
 * never sees `rounded-composer` clash with `rounded-md`. Taken from the token source, so a new step
 * is known here the moment it exists; `text-composer-touch` is theme.css's own. The names alone
 * (tokens/src/redesign-names.ts, written from the tokens), never their values: every page a Bot
 * builds carries `cn()` through the artifacts kit, and pays for nothing it doesn't use.
 */
export const THEME_NAMES = {
  text: [
    ...TYPE_NAMES.filter((name) => !name.includes("--")),
    ...SIZE_NAMES,
    "composer-touch",
  ],
  radius: RADIUS_NAMES.filter((name) => name !== "base"),
  shadow: [...SHADOW_NAMES],
};

const merge = extendTailwindMerge({ extend: { theme: THEME_NAMES } });

export function cn(...inputs: ClassValue[]) {
  return merge(clsx(inputs));
}
