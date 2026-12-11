import { useEffect, useRef } from "react";
import { ArtifactErrorNotice } from "@/components/artifacts/error";
import { usePageConsent } from "@/components/artifacts/page-consent/page-consent-dialog";
import { onArtifactActivity } from "@/lib/artifacts/activity";
import { useArtifactBridge } from "@/lib/artifacts/bridge";
import {
  offerPageCapabilities,
  pageHasCapability,
} from "@/lib/artifacts/bridge/capabilities/page-capabilities";
import { useFrameAddress } from "@/lib/artifacts/frame-address";
import { PAGE_FRAME_ALLOW, PAGE_FRAME_SANDBOX } from "./page-frame-policy";

/**
 * A page artifact, running in its sandbox.
 *
 * The page is served from the artifacts host, never the app's address, always with
 * `Content-Security-Policy: sandbox allow-scripts`, and framed here with `sandbox="allow-scripts"`
 * and never `allow-same-origin`, so it runs with an opaque origin and reaches nothing of OpenBot's.
 * Its address (`contentUrl`) is the server's: on the app it carries a signed ticket of a few minutes
 * naming the person, since the app's session never reaches the artifacts host; on the artifacts
 * host the host's own session is enough. Because the ticket runs out, the frame loads an address
 * read within the last couple of minutes (lib/artifacts/frame-address.ts), never the cached one.
 *
 * The bridge (lib/artifacts/bridge) is made before the frame can load: the frame's address is set in
 * the same render, and every version is a new frame (its `key`), so a new bridge. It carries the
 * theme in, the page's height and errors out, and links the page follows. An error shows under the
 * frame with Try fixing, which asks the Bot in the artifact's conversation to fix it.
 *
 * WHAT THE PAGE MAY ASK OF THE PERSON (`collaborate`): for somebody signed in to the organization,
 * the page's `openbot.use(...)` capabilities are offered (lib/artifacts/bridge/capabilities/
 * page-capabilities.ts), each asked for in the consent dialog the first time, and a shared document
 * another viewer writes reaches the page. Never on a public link or an outside invitation: there a
 * page is told every capability is unavailable.
 */
export function PageFrame({
  artifactId,
  version,
  title,
  contentUrl,
  conversationId,
  collaborate = false,
}: {
  artifactId: string;
  version: number;
  title: string;
  /** The page's address on the artifacts host, from the version the viewer read. */
  contentUrl: string | null | undefined;
  /** The conversation the artifact was made in, where Try fixing asks. */
  conversationId?: string | null;
  /** The viewer is somebody signed in to the organization, who may give the page capabilities. */
  collaborate?: boolean;
}) {
  if (!contentUrl)
    return (
      <p
        className="p-4 text-muted-foreground text-sm"
        data-slot="artifact-page-frame"
      >
        This page can't be shown here. Open it from its link.
      </p>
    );
  return (
    <FreshPage
      artifactId={artifactId}
      collaborate={collaborate}
      conversationId={conversationId ?? null}
      key={`${artifactId}:${version}`}
      title={title}
      version={version}
    />
  );
}

/**
 * The page at an address that is good now (`useFrameAddress`), never the one from the version read
 * as it was cached: that one's ticket may have run out, and a private page would answer "Not found".
 */
function FreshPage({
  artifactId,
  version,
  title,
  conversationId,
  collaborate,
}: {
  artifactId: string;
  version: number;
  title: string;
  conversationId: string | null;
  collaborate: boolean;
}) {
  const address = useFrameAddress(artifactId, version);
  if (address === undefined)
    return (
      <div
        aria-busy="true"
        className="flex min-h-96 flex-1 bg-background"
        data-slot="artifact-page-frame-loading"
      />
    );
  if (address === null)
    return (
      <p
        className="p-4 text-muted-foreground text-sm"
        data-slot="artifact-page-frame"
      >
        This page can't be shown here. Open it from its link.
      </p>
    );
  return (
    <SandboxedPage
      artifactId={artifactId}
      collaborate={collaborate}
      contentUrl={address}
      conversationId={conversationId}
      title={title}
      version={version}
    />
  );
}

function SandboxedPage({
  artifactId,
  version,
  title,
  contentUrl,
  conversationId,
  collaborate,
}: {
  artifactId: string;
  version: number;
  title: string;
  contentUrl: string;
  conversationId: string | null;
  collaborate: boolean;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const bridge = useArtifactBridge(frame, { artifactId, version });
  const { askConsent, dialog } = usePageConsent();
  // Read when an event comes, so a new render doesn't withdraw the offer and what was granted.
  const emit = useRef(bridge.emit);
  emit.current = bridge.emit;

  useEffect(() => {
    if (!collaborate) return;
    const withdraw = offerPageCapabilities(artifactId, askConsent);
    // Another viewer wrote a shared document: the page hears it, if it has storage.
    const stop = onArtifactActivity(artifactId, (activity) => {
      if (!activity.artifactChanged.includes("pageData")) return;
      if (!pageHasCapability(artifactId, "storage")) return;
      emit.current("storage", "shared-changed", {
        key: activity.documentKey ?? null,
      });
    });
    return () => {
      stop();
      withdraw();
    };
  }, [artifactId, askConsent, collaborate]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <iframe
        // The page's own Full screen works: see `PAGE_FRAME_ALLOW`.
        allow={PAGE_FRAME_ALLOW}
        className="block h-full min-h-96 w-full flex-1 border-0 bg-background"
        data-slot="artifact-page-frame"
        ref={frame}
        referrerPolicy="no-referrer"
        sandbox={PAGE_FRAME_SANDBOX}
        src={contentUrl}
        title={title}
      />
      {bridge.error ? (
        <div className="p-3">
          <ArtifactErrorNotice
            artifactId={artifactId}
            conversationId={conversationId ?? ""}
            error={bridge.error}
            title={title}
            version={version}
          />
        </div>
      ) : null}
      {collaborate ? dialog : null}
    </div>
  );
}
