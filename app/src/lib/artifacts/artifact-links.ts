import type { AnyRouter } from "@tanstack/react-router";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";

/**
 * A LINK TO ONE OF THIS OPENBOT'S ARTIFACTS OPENS IN THE APP, WHERE THE PERSON IS SIGNED IN.
 *
 * A Bot gives the person an artifact's link (`url` in its artifact tools' answers): the artifacts
 * host's address, `artifacts.open.bot/<id>`, or `127.0.0.1:3011/<id>` in OpenBot Desktop. Written in
 * its words it was a new-tab link, and a new tab is another browser's: OpenBot Desktop hands a
 * new-tab link to the system browser, which holds no OpenBot session, so the person's own artifact
 * opened on the sharing wall ("isn't there, or hasn't been shared with you"), and on a single-user
 * OpenBot its Sign in led to a raw error (Heidi, 1.2.12). In a browser it opened a tab that had to
 * sign in again before it showed anything.
 *
 * So a plain click on one opens the artifact here, the way a chat card's Open does: beside the
 * conversation where the screen has that panel, and on its own page anywhere else. The link keeps
 * its address, so a modified or middle click, Copy link, and a link pasted somewhere else still go
 * to the artifacts host, which signs the person in itself (artifacts-host/host-page.tsx).
 *
 * Claude and ChatGPT do the same with what they make in a conversation: it opens in a panel beside
 * the conversation (Claude's artifacts, ChatGPT's canvas), not in another window.
 */

/** An artifact's id: random and URL-safe, as the server makes them (artifacts/host/routes.ts). */
const ARTIFACT_ID = /^[A-Za-z0-9_-]{16,64}$/;
const VERSION = /^[1-9][0-9]{0,8}$/;

export type ArtifactLinkTarget = { id: string; version?: number };

/**
 * The artifact a link names, or null for a link that is not to one of this OpenBot's artifacts:
 * `<artifacts host>/<id>` or `<artifacts host>/<id>/v/<n>`, and, where there is no artifacts host,
 * the app's own `/?artifact=<id>` (the server's `artifactLinkIn`).
 */
export function artifactOfLink(
  href: string | undefined,
  places: { artifactsOrigin?: string; appOrigin: string },
): ArtifactLinkTarget | null {
  if (!href) return null;
  let url: URL;
  try {
    url = new URL(href, places.appOrigin);
  } catch {
    return null;
  }
  if (places.artifactsOrigin && url.origin === places.artifactsOrigin) {
    const [id, v, version, ...rest] = url.pathname.split("/").slice(1);
    if (!id || !ARTIFACT_ID.test(id) || rest.length > 0) return null;
    if (v === undefined) return { id };
    if (v === "v" && version !== undefined && VERSION.test(version))
      return { id, version: Number(version) };
    return null;
  }
  if (url.origin === places.appOrigin && url.pathname === "/") {
    const id = url.searchParams.get("artifact");
    if (!id || !ARTIFACT_ID.test(id)) return null;
    const version = url.searchParams.get("artifactVersion");
    return version && VERSION.test(version)
      ? { id, version: Number(version) }
      : { id };
  }
  return null;
}

/** The screens with the artifact panel beside them (`artifactPanelSearch`). */
const PANEL_ROUTES = new Set([
  "/_authed/_app/channel/$channelId",
  "/_authed/_app/group/$channelId",
  "/_authed/_app/artifacts",
]);

/** Opens an artifact in the app: in the panel where the screen has one, on its own page elsewhere. */
export function openArtifactInApp(
  router: AnyRouter,
  target: ArtifactLinkTarget,
): void {
  const screen = router.state.matches.at(-1)?.routeId;
  if (screen !== undefined && PANEL_ROUTES.has(screen)) {
    void router.navigate({
      to: ".",
      search: (previous: Record<string, unknown>) => ({
        ...previous,
        artifact: target.id,
        artifactVersion: target.version,
        settings: undefined,
        watch: undefined,
        details: undefined,
      }),
    } as never);
    return;
  }
  void router.navigate({
    to: "/artifacts/$artifactId",
    params: { artifactId: target.id },
    search: { version: target.version },
  } as never);
}

/**
 * The artifact a click on a link should open in the app instead, or null to leave the click alone:
 * a plain left click, in the app (never on the artifacts host's own page, whose router has no such
 * screen), on a link to one of this OpenBot's artifacts. Where the deployment's description hasn't
 * been read yet the click is left alone and goes where it always went.
 */
export function artifactClickTarget(
  event: Pick<
    MouseEvent,
    | "defaultPrevented"
    | "button"
    | "metaKey"
    | "ctrlKey"
    | "shiftKey"
    | "altKey"
  >,
  href: string | undefined,
): ArtifactLinkTarget | null {
  if (
    event.defaultPrevented ||
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey ||
    typeof window === "undefined"
  )
    return null;
  const artifactsOrigin = queryClient.getQueryData<DeploymentCapabilities>(
    deploymentKeys.capabilities(),
  )?.artifactsOrigin;
  const appOrigin = window.location.origin;
  if (artifactsOrigin === appOrigin) return null;
  return artifactOfLink(href, { artifactsOrigin, appOrigin });
}
