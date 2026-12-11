import type { Slide } from "@openbot/shared/artifacts/kinds";
import { createRoot } from "react-dom/client";
import {
  ArtifactAssetsContext,
  SlideCanvas,
} from "@/components/artifacts/kinds";
import {
  artifactTheme,
  DefaultDesignContext,
} from "@/components/artifacts/kinds/designs";
import { ScaledSlide } from "@/components/artifacts/kinds/slides";
import {
  DECK,
  ILLUSTRATION_DATA,
  ILLUSTRATION_SHA,
} from "./artifact-print.fixture";

/**
 * The print fixture's deck as the app draws it on screen: each slide by the viewer's own renderer,
 * scaled to 1280px wide, under `[data-compare-slide="<index>"]`. artifact-print-browser.test.ts
 * puts each beside the same slide from the print page and compares the two pictures.
 */
// As the viewer draws the deck: in its theme, or the default design when it has none.
const { theme, inDefault } = artifactTheme(DECK.theme);
const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <ArtifactAssetsContext.Provider
      value={(sha) =>
        sha === ILLUSTRATION_SHA ? ILLUSTRATION_DATA : undefined
      }
    >
      <DefaultDesignContext.Provider value={inDefault}>
        <div className="flex flex-col">
          {DECK.slides.map((slide: Slide, index) => (
            <div
              data-compare-slide={index}
              // biome-ignore lint/suspicious/noArrayIndexKey: the deck's slides, in order.
              key={index}
              style={{ width: 1280 }}
            >
              <ScaledSlide>
                <SlideCanvas
                  content={DECK}
                  index={index}
                  slide={slide}
                  theme={theme}
                />
              </ScaledSlide>
            </div>
          ))}
        </div>
      </DefaultDesignContext.Provider>
    </ArtifactAssetsContext.Provider>,
  );
}
