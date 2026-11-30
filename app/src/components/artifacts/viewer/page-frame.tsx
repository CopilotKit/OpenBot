import { useRef } from "react";
import { ArtifactErrorNotice } from "@/components/artifacts/error";
import { useArtifactBridge } from "@/lib/artifacts/bridge";

/**
 * A page artifact, running in its sandbox.
 *
 * The page is served from the artifacts host, never the app's address, always with
 * `Content-Security-Policy: sandbox allow-scripts`, and framed here with `sandbox="allow-scripts"`
 * and never `allow-same-origin`, so it runs with an opaque origin and reaches nothing of OpenBot's.
 * Its address (`contentUrl`) is the server's: on the app it carries a signed ticket of a few minutes
 * naming the person, since the app's session never reaches the artifacts host; on the artifacts
 * host the host's own session is enough.
 *
 * The bridge (lib/artifacts/bridge) is made before the frame can load: the frame's address is set in
 * the same render, and every version is a new frame (its `key`), so a new bridge. It carries the
 * theme in, the page's height and errors out, and links the page follows. An error shows under the
 * frame with Try fixing, which asks the Bot in the artifact's conversation to fix it.
 */
export function PageFrame({
  artifactId,
  version,
  title,
  contentUrl,
  conversationId,
}: {
  artifactId: string;
  version: number;
  title: string;
  /** The page's address on the artifacts host, from the version the viewer read. */
  contentUrl: string | null | undefined;
  /** The conversation the artifact was made in, where Try fixing asks. */
  conversationId?: string | null;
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
    <SandboxedPage
      artifactId={artifactId}
      contentUrl={contentUrl}
      conversationId={conversationId ?? null}
      key={`${artifactId}:${version}`}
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
}: {
  artifactId: string;
  version: number;
  title: string;
  contentUrl: string;
  conversationId: string | null;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const bridge = useArtifactBridge(frame, { artifactId, version });
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <iframe
        className="block h-full min-h-96 w-full flex-1 border-0 bg-background"
        data-slot="artifact-page-frame"
        ref={frame}
        referrerPolicy="no-referrer"
        sandbox="allow-scripts"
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
    </div>
  );
}
