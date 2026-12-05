/**
 * What OpenBot Desktop says on a build that never updates itself (an internal or candidate build,
 * or one without the updater). The setup window's Updates section and Settings › This computer both
 * say it up front, with nothing to check, and from these words alone, so the two can't drift.
 */
export const DOESNT_UPDATE_ITSELF =
  "This version of OpenBot doesn't update itself. Install a released version of OpenBot to get updates.";

/**
 * How ready a newer OpenBot Desktop is to install, as the desktop app says
 * (desktop/src-tauri/src/app_update.rs, `Readiness`): its downloads arriving in the background
 * while this version keeps running, or all of them here.
 */
export type UpdateReadiness =
  | { state: "preparing"; done: number; total: number }
  | { state: "ready" };

/**
 * What OpenBot Desktop says of a newer version, with how ready it is. The banner in OpenBot's page,
 * Settings › This computer and the setup window all say it in these words. While it downloads the
 * share shown stops at 99%, so 100% is only ever said as "ready to install".
 *
 * Short enough for the banner's one line beside Update and restart at the default window width,
 * for a release's version, so the page under the banner never moves as the state changes
 * (app/tests/update-banner-layout.test.tsx).
 *
 * `app` names what is updated. The banner in OpenBot's page says "OpenBot Desktop": that page can
 * come from an OpenBot elsewhere, on another release than the app around it, and a bare "OpenBot
 * 1.2.9" read as an update of that OpenBot, down from the v1.2.10 it showed.
 */
export function updateOffered(
  version: string,
  ready?: UpdateReadiness | null,
  app = "OpenBot",
): string {
  if (ready?.state === "ready") {
    return `${app} ${version} is ready to install. It takes a few minutes.`;
  }
  if (ready?.state === "preparing") {
    const share =
      ready.total > 0
        ? Math.min(99, Math.floor((ready.done / ready.total) * 100))
        : 0;
    return `${app} ${version} is downloading in the background (${share}%).`;
  }
  return `${app} ${version} is available.`;
}

/**
 * Whether an Update and restart is under way, so its button says "Downloading…" in place of itself.
 * It is once the desktop app is downloading (`installing`, which it reports), or from the press in
 * an app that installs from where it is.
 *
 * An app open from its disk image (`movesFirst`, desktop/src-tauri/src/app_location.rs) asks to move
 * to Applications first, in its own dialog, and downloads nothing until it has moved. Until then the
 * button stays as it was, as an app's window does while LetsMove or Electron's move to Applications
 * asks. Absent from a desktop app older than the field, which never asks.
 */
export function updateUnderWay(
  pressed: boolean,
  installing: object | null | undefined,
  movesFirst: boolean | undefined,
): boolean {
  return (installing ?? null) !== null || (pressed && movesFirst !== true);
}

/**
 * Whether a page says "couldn't install the update" when Update and restart comes back refused. An
 * app that asks to move first has already said in its own dialog how that went: Not now, or a move
 * that failed. Saying it again under the button would call the person's own choice a failure.
 */
export function saysInstallFailure(movesFirst: boolean | undefined): boolean {
  return movesFirst !== true;
}
