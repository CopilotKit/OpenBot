import { IconSparkles } from "./icons";

/**
 * The tile for a provider whose owner gives no mark we may use (Google Gemini, Grok, Amazon Bedrock:
 * shared/ai-provider-brands.ts says why for each). OpenBot's neutral sparkles, in the marks' own
 * tile and ink, as the web app's `ProviderTile` draws them.
 *
 * Never the provider's letter or anything else we drew: it would read as the vendor's own mark (see
 * shared/marks/README.md). An empty column read as a picture that failed to load (OB-DESIGN-11,
 * found in the 1.3.4 Windows release check).
 *
 * Decorative, like a mark: the row's name already says what it is.
 */
export function NoMark() {
  return (
    <div
      className="mark-tile mark-icon"
      aria-hidden="true"
      data-icon="sparkles"
      data-provider-no-mark=""
    >
      <IconSparkles />
    </div>
  );
}
