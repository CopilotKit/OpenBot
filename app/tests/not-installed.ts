/**
 * WHAT A TEST'S BROWSER BUILD LEAVES OUT: packages the app's code imports on demand that OpenBot never installs.
 *
 * CopilotKit's generative UI loads `maplibre-gl` only where a map card is drawn, as an optional peer, and OpenBot
 * ships no map (lib/copilot/a2ui.ts). A build that reaches it without leaving it out fails to resolve it, whatever the
 * page draws. Each browser test once wrote the list by hand, and a build that didn't (the page budget's, once its
 * fixtures mounted pages through the app's route tree) failed on it. So there is one list: `browserBuild` adds it to
 * every build, and a test that calls `Bun.build` itself passes it (app/tests/not-installed-builds.test.ts holds them
 * to it). A new optional peer the app reaches goes here, once.
 */
export const NOT_INSTALLED: string[] = ["maplibre-gl"];
