import { type ReactNode, useRef, useState } from "react";
import useMeasure from "react-use-measure";
import { useDarkMode } from "@/components/artifacts/kinds/theme";
import { ScaledThumbnail } from "@/components/artifacts/kinds/thumbnail";
import { getDownloadArtifactAssetUrl } from "@/lib/api/generated/artifacts/artifacts";
import type { ArtifactThumbnail } from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { useArtifactBridge } from "@/lib/artifacts/bridge";
import { useFrameAddress } from "@/lib/artifacts/frame-address";
import type { SourceFile } from "@/lib/artifacts/source";
import { SourceView } from "./artifact-preview";

/** The screen a page is pictured on, and run on while it has no picture yet: 1280 by 720. */
const SCREEN_WIDTH = 1280;
const SCREEN_HEIGHT = 720;

/**
 * A page artifact, for a card or a list: its whole 1280 by 720 screen, scaled to fit the box it is
 * given and centred on the surface around it, as a deck's first slide is. Never cut: a card shorter
 * than 16:9 shows all of the page's first screen, top to bottom.
 *
 * - Its still picture, when the server has made it (`thumbnail`): the light or the dark one, as
 *   the app is. Each is a file of the artifact, read through its asset route like any other.
 * - While the picture is being made, the page itself, running in its sandbox at a 1280 by 720
 *   screen and scaled down to the box: the same address and `sandbox="allow-scripts"` frame the
 *   viewer uses (never `allow-same-origin`), loaded lazily, out of reach of the pointer and the
 *   keyboard. Its bridge gives it the app's theme and nothing else. When the picture arrives, it
 *   takes the frame's place once it has loaded.
 * - With neither (no artifacts host here), the page's own source.
 */
export function PageGlimpse({
  artifactId,
  version,
  title,
  contentUrl,
  thumbnail,
  files,
}: {
  artifactId: string;
  version: number;
  title: string;
  contentUrl: string | null | undefined;
  thumbnail: ArtifactThumbnail | null | undefined;
  files: readonly SourceFile[];
}) {
  const dark = useDarkMode();
  // Running before the picture came: it runs on until the picture has loaded over it.
  const [ranFirst] = useState(!thumbnail);
  const [shown, setShown] = useState(false);
  const [broken, setBroken] = useState(false);
  const picture =
    thumbnail && !broken ? (dark ? thumbnail.dark : thumbnail.light) : null;
  // Whether there is an artifacts host to run the page from; the address itself is read fresh by the
  // frame (`useFrameAddress`), since the one in the cached version read may have run out.
  const live = Boolean(contentUrl);

  return (
    <FittedScreen>
      {live && (!picture || (ranFirst && !shown)) ? (
        <LiveFrame artifactId={artifactId} title={title} version={version} />
      ) : null}
      {picture ? (
        <img
          alt=""
          className="absolute inset-0 size-full bg-background object-contain"
          data-slot="artifact-page-thumbnail"
          decoding="async"
          draggable={false}
          height={thumbnail?.height}
          loading="lazy"
          onError={() => setBroken(true)}
          onLoad={() => setShown(true)}
          src={getDownloadArtifactAssetUrl(
            organizationId(),
            artifactId,
            picture.sha256,
          )}
          width={thumbnail?.width}
        />
      ) : null}
      {!live && !picture ? (
        <div className="absolute inset-0 [&_[data-mode=thumbnail]]:h-full [&_[data-mode=thumbnail]]:rounded-none [&_[data-mode=thumbnail]]:ring-0">
          <ScaledThumbnail kind="page" width={720}>
            <SourceView files={files.slice(0, 1)} />
          </ScaledThumbnail>
        </div>
      ) : null}
    </FittedScreen>
  );
}

/**
 * The page's 1280 by 720 screen, as large as fits the box whole, centred on the muted surface with
 * the edge a deck's slide has on a card (`SlidesView`'s thumbnail): the same look for both kinds.
 */
function FittedScreen({ children }: { children: ReactNode }) {
  const [measure, bounds] = useMeasure({ offsetSize: true });
  const scale =
    bounds.width && bounds.height
      ? Math.min(bounds.width / SCREEN_WIDTH, bounds.height / SCREEN_HEIGHT)
      : 0;
  return (
    <div
      className="absolute inset-0 flex items-center justify-center bg-muted p-3"
      data-slot="artifact-page-glimpse"
    >
      <div className="flex size-full items-center justify-center" ref={measure}>
        <div
          className="relative shrink-0 overflow-hidden rounded-md bg-background shadow-xs ring-1 ring-border"
          data-slot="artifact-page-screen"
          style={{
            width: SCREEN_WIDTH * scale,
            height: SCREEN_HEIGHT * scale,
            visibility: scale ? "visible" : "hidden",
          }}
        >
          {children}
        </div>
      </div>
    </div>
  );
}

/**
 * The page at an address good now (`useFrameAddress`), kept for the frame's life: a read again for
 * the picture brings a new ticket, and a new address would load the page again.
 */
function LiveFrame({
  artifactId,
  version,
  title,
}: {
  artifactId: string;
  version: number;
  title: string;
}) {
  const address = useFrameAddress(artifactId, version);
  if (!address) return null;
  return (
    <ScaledFrame
      artifactId={artifactId}
      src={address}
      title={title}
      version={version}
    />
  );
}

/** The page running at a 1280 by 720 screen, scaled to the screen's box. */
function ScaledFrame({
  artifactId,
  version,
  title,
  src,
}: {
  artifactId: string;
  version: number;
  title: string;
  src: string;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [measure, bounds] = useMeasure({ offsetSize: true });
  // The theme, as the viewer's frame gets it. Errors and links are the viewer's business, not a
  // glimpse's.
  useArtifactBridge(frame, { artifactId, version, onOpenLink: () => {} });
  const scale = bounds.width ? bounds.width / SCREEN_WIDTH : 0;
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden bg-background select-none"
      inert
      ref={measure}
    >
      <iframe
        className="absolute top-0 left-0 border-0 bg-background"
        data-slot="artifact-page-live"
        loading="lazy"
        ref={frame}
        referrerPolicy="no-referrer"
        sandbox="allow-scripts"
        src={src}
        style={{
          width: SCREEN_WIDTH,
          height: SCREEN_HEIGHT,
          transform: `scale(${scale})`,
          transformOrigin: "top left",
          visibility: scale ? "visible" : "hidden",
        }}
        tabIndex={-1}
        title={title}
      />
    </div>
  );
}
