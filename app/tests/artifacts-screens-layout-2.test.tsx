import { describe } from "bun:test";
import {
  holdsItsLayout,
  layoutPart,
  withArtifactsBrowser,
} from "./artifacts-screens.harness";
import { ownBrowsersAsked } from "./browser-engines";
import { test } from "./renderer-crash";
import { endWaitsAfterAll } from "../../tests/support/wait-until";

/**
 * The artifact screens hold their layout, part 2 of the files the cases are dealt over
 * (artifacts-screens.harness.ts): each screen in light and dark, wide, narrow and on a phone, with
 * nothing scrolling sideways, no control cut off, a dialog on the screen and nothing the server
 * refused. The flows of the same screens are in artifacts-screens.test.tsx.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/artifacts-screens-layout-2.test.tsx
 */
// Opens its own browser, so it runs where Chromium is selected (browser-engines.ts).
const asked = ownBrowsersAsked();
withArtifactsBrowser(asked);

describe.concurrent.skipIf(!asked)(
  "the artifact screens hold their layout",
  () => {
    endWaitsAfterAll();
    for (const layout of layoutPart(2))
      test(layout.name, () => holdsItsLayout(layout), 60_000);
  },
);
