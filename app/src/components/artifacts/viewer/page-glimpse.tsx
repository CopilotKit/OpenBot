import { useRef, useState } from "react";
import useMeasure from "react-use-measure";
import { ScaledThumbnail } from "@/components/artifacts/kinds/thumbnail";
import { useDarkMode } from "@/components/artifacts/kinds/theme";
import { getDownloadArtifactAssetUrl } from "@/lib/api/generated/artifacts/artifacts";
import type { ArtifactThumbnail } from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { useArtifactBridge } from "@/lib/artifacts/bridge";
import type { SourceFile } from "@/lib/artifacts/source";
import { SourceView } from "./artifact-preview";

/** The screen a page is pictured on, and run on while it has no picture yet: 1280 by 720. */
const SCREEN_WIDTH = 1280;
const SCREEN_HEIGHT = 720;

/**
 * The top of a page artifact, for a card or a list, filling its box from the top.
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
  // The frame keeps the address it first loaded: a read again for the picture brings a new ticket,
  // and a new address would load the page again.
  const [frameUrl] = useState(contentUrl);
  // Running before the picture came: it runs on until the picture has loaded over it.
  const [ranFirst] = useState(!thumbnail);
  const [shown, setShown] = useState(false);
  const [broken, setBroken] = useState(false);
  const picture =
    thumbnail && !broken ? (dark ? thumbnail.dark : thumbnail.light) : null;
  const live = frameUrl ?? contentUrl;

  return (
    <div className="absolute inset-0" data-slot="artifact-page-glimpse">
      {live && (!picture || (ranFirst && !shown)) ? (
        <LiveFrame
          artifactId={artifactId}
          src={live}
          title={title}
          version={version}
        />
      ) : null}
      {picture ? (
        <img
          alt=""
          className="absolute inset-0 size-full bg-background object-cover object-top"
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
        <div className="[&_[data-mode=thumbnail]]:rounded-none [&_[data-mode=thumbnail]]:ring-0">
          <ScaledThumbnail kind="page" width={720}>
            <SourceView files={files.slice(0, 1)} />
          </ScaledThumbnail>
        </div>
      ) : null}
    </div>
  );
}

/** The page running at a 1280 by 720 screen, scaled to the box's width. */
function LiveFrame({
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
