import type { ThemeOverride } from "@openbot/shared/artifacts/kinds";

/**
 * What every kind's renderer takes.
 *
 * - `content`: the artifact's content, already checked against its kind's schema.
 * - `theme`: a restyling laid over the content's own theme (if it has one) and OpenBot's tokens.
 * - `mode`: `view` is the artifact itself, to read and use; `thumbnail` is a small still picture
 *   of it for a card or a list, with no controls.
 */
export type KindViewProps<C> = {
  content: C;
  theme?: ThemeOverride;
  mode: "view" | "thumbnail";
};
