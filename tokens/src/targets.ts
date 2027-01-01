/**
 * Every copy of the scheme outside this package. Code that can import the package imports it
 * instead and isn't listed (the Recorder's in-page notice does). A new copy goes here, or the test
 * that holds the copies to the scheme can't see it.
 */

/** Hand-written files with one or more regions the generator fills. */
export const REGIONS = [
  // The web app, and the Recorder's pages, which import it.
  "app/src/theme.css",
  // OpenBot Desktop's setup window, its sign-in page and its native first paint.
  "desktop/src/styles.css",
  "desktop/src-tauri/src/connected/sign_in.rs",
  "desktop/src-tauri/src/first_paint.rs",
  // OpenBot Mobile's stylesheet, under HeroUI Native's names (docs/app-guidelines.md).
  "mobile/global.css",
] as const;

/** Files the generator writes whole. */
export const WHOLE_FILES = [
  // OpenBot Mobile, which builds from mobile/ alone and can't import a workspace package.
  "mobile/src/scheme.ts",
  // The web app's manifest, whose colors a phone paints an added app's splash and bar with.
  "app/public/manifest.webmanifest",
  // The same for OpenBot Cloud's staging copy, naming its grey icons (app/src/lib/page-icon.ts).
  "app/public/manifest-staging.webmanifest",
  // The page a Bot builds as an artifact, which runs in a sandboxed frame with none of the app's
  // stylesheets. The artifacts kit (app/scripts/build-artifacts-kit.ts) hands it to every page.
  "app/src/lib/artifacts/tokens.css",
  // The new design's surfaces, corners, type, glass and the 16 finishes' roles (redesign.ts).
  "app/src/redesign.css",
  // The 16 finishes for OpenBot Mobile, which can't import this package, so every Bot keeps one
  // colour on every device.
  "mobile/src/finishes.ts",
  // How a material's orb (Marble and the metals) is lit, for OpenBot Mobile's orb, from the same
  // values as the web app's.
  "mobile/src/finish-lighting.ts",
  // The new design's surfaces and added colors for OpenBot Mobile, as hex it can draw.
  "mobile/src/redesign-palette.ts",
  // The new design's font weights for OpenBot Mobile, each drawn from Inter's variable face.
  "mobile/src/redesign-weights.ts",
  // The new design's names for text sizes, corners and shadows, without their values, for `cn()`,
  // which every page a Bot builds carries through the artifacts kit.
  "tokens/src/redesign-names.ts",
] as const;
