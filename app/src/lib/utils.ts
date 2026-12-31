import { RADII, SHADOWS, SIZES, TYPE } from "@openbot/tokens/redesign";
import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * The theme's own names for text sizes, corners and shadows, beyond Tailwind's t-shirt sizes.
 * tailwind-merge knows only t-shirt sizes, so without these it reads `text-13` or `text-action` as
 * a text colour (a colour beside it drops the size) and `shadow-dock` as a shadow colour, and
 * never sees `rounded-composer` clash with `rounded-md`. Taken from the token source, so a new step
 * is known here the moment it exists; `text-composer-touch` is theme.css's own.
 */
export const THEME_NAMES = {
  text: [
    ...Object.keys(TYPE).filter((name) => !name.includes("--")),
    ...SIZES.map(String),
    "composer-touch",
  ],
  radius: Object.keys(RADII).filter((name) => name !== "base"),
  shadow: Object.keys(SHADOWS),
};

const merge = extendTailwindMerge({ extend: { theme: THEME_NAMES } });

export function cn(...inputs: ClassValue[]) {
  return merge(clsx(inputs));
}
