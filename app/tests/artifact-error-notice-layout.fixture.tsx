import { createRoot } from "react-dom/client";
import { ArtifactErrorNotice } from "@/components/artifacts/error";
import { GALLERY } from "@/components/gallery/cards";

/**
 * The artifact error notice in its states, under one of the app's own cards (the Record card, at its
 * gallery preview), at the width of a conversation's column, for artifact-error-notice-layout.test.tsx
 * to load in Chromium. `?width=<px>` is the column's width.
 *
 * Three notices: the first to open its details, the second whose send fails, the third whose send
 * goes. The test presses their buttons.
 */
const width = Number(new URLSearchParams(location.search).get("width") ?? 720);
const record = GALLERY.find((card) => card.name === "showRecord");

const ERROR = {
  message: "TypeError: Cannot read properties of undefined (reading 'map')",
  stack: [
    "TypeError: Cannot read properties of undefined (reading 'map')",
    "    at Budget (https://artifacts.open.bot/9f2c4e1a7b3d4c5e8f9a0b1c2d3e4f50/content/page.tsx:12:18)",
    "    at renderWithHooks (react-dom.production.js:1:41231)",
    "    at updateFunctionComponent (react-dom.production.js:1:52119)",
    "    at beginWork (react-dom.production.js:1:60822)",
  ].join("\n"),
};

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <div
      className="flex flex-col gap-4 bg-background p-4"
      style={{ width }}
      data-column=""
    >
      {record ? <record.Component {...(record.preview ?? {})} /> : null}
      <div data-notice="details">
        <ArtifactErrorNotice
          artifactId="9f2c4e1a7b3d4c5e8f9a0b1c2d3e4f50"
          conversationId="c1"
          error={ERROR}
          onTryFixing={() => undefined}
          title="Weekend trip budget"
          version={3}
        />
      </div>
      <div data-notice="failed">
        <ArtifactErrorNotice
          artifactId="9f2c4e1a7b3d4c5e8f9a0b1c2d3e4f50"
          conversationId="c1"
          error={{ message: "ReferenceError: total is not defined" }}
          onTryFixing={() => Promise.reject(new Error("Offline"))}
          title="Weekend trip budget"
          version={4}
        />
      </div>
      <div data-notice="sent">
        <ArtifactErrorNotice
          artifactId="9f2c4e1a7b3d4c5e8f9a0b1c2d3e4f50"
          conversationId="c1"
          error={ERROR}
          onTryFixing={() => undefined}
          title="A dashboard with a very long title that has to give way in a narrow column"
          version={12}
        />
      </div>
    </div>,
  );
