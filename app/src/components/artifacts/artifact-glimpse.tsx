import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  artifactCurrentContentQueryOptions,
  artifactThumbnailQueryOptions,
  artifactVersionQueryOptions,
} from "@/lib/artifacts/queries";
import { sourceFiles } from "@/lib/artifacts/source";
import { cn } from "@/lib/utils";
import { KindIcon } from "./kind-icon";
import { ArtifactPreview } from "./viewer/artifact-preview";
import { PageGlimpse } from "./viewer/page-glimpse";

/** Whether the element has come within a screen of being seen. Once true, it stays true. */
function useNear<T extends Element>() {
  const ref = useRef<T>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!element || near) return;
    if (typeof IntersectionObserver === "undefined") {
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setNear(true);
      },
      { rootMargin: "100% 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [near]);
  return { ref, near };
}

/**
 * The top of an artifact, drawn at half size and cut off at the box's height, fading out at the
 * bottom: the artifact itself, drawn by the same components as the viewer, not a picture of it, so
 * it follows light and dark. Read only once it nears the screen, so a long list reads only what is
 * looked at. A given version (a chat card's) or the current one (a list's).
 *
 * A page shows its still picture, light or dark as the app is, which the server makes after each
 * save; until it has, the page itself runs in its sandbox, scaled down (`PageGlimpse`). A deck
 * shows its whole first slide and a diagram the whole diagram, scaled to fit the box.
 */
export function ArtifactGlimpse({
  artifactId,
  kind,
  version,
  title,
  className = "h-36",
}: {
  artifactId: string;
  kind: string;
  /** The version to show; the current one when absent. */
  version?: number;
  title: string;
  className?: string;
}) {
  const { ref, near } = useNear<HTMLDivElement>();
  const page = kind === "page";
  const pinned = useQuery({
    ...artifactVersionQueryOptions(artifactId, version ?? 1),
    enabled: near && version !== undefined,
  });
  const current = useQuery({
    ...artifactCurrentContentQueryOptions(artifactId),
    enabled: near && version === undefined,
  });
  const content = version === undefined ? current.data : pinned.data;
  // A page read before its picture was made asks again, apart, until the picture comes.
  const picture = useQuery({
    ...artifactThumbnailQueryOptions(artifactId, content?.version.number ?? 1),
    enabled: page && content?.thumbnail === null,
  });
  // Faded at the bottom where it runs on past the box. Not a deck's first slide or a diagram, drawn
  // whole, nor a page, whose own colours needn't be the app's: a light page faded to a dark card
  // reads as a smudge.
  const faded = kind !== "slides" && kind !== "diagram" && !page;
  return (
    <div
      aria-hidden
      className={cn("relative overflow-hidden bg-background", className)}
      data-slot="artifact-glimpse"
      ref={ref}
    >
      {page && content ? (
        <PageGlimpse
          artifactId={artifactId}
          contentUrl={content.contentUrl}
          files={sourceFiles(kind, content.content)}
          key={content.version.number}
          thumbnail={content.thumbnail ?? picture.data}
          title={title}
          version={content.version.number}
        />
      ) : !page && content ? (
        // The kinds' own thumbnail: the artifact drawn at a page's width and scaled to the box.
        <div
          className="pointer-events-none h-full select-none [&_[data-mode=thumbnail]]:rounded-none [&_[data-mode=thumbnail]]:ring-0"
          inert
        >
          <ArtifactPreview
            content={content.content}
            files={sourceFiles(kind, content.content)}
            kind={kind}
            mode="thumbnail"
            title={title}
            version={content.version.number}
          />
        </div>
      ) : (
        <div className="grid h-full place-items-center">
          <KindIcon className="size-8 text-muted-foreground/40" kind={kind} />
        </div>
      )}
      {faded || !content ? (
        <div className="absolute inset-x-0 bottom-0 h-12 bg-linear-to-t from-background to-transparent" />
      ) : null}
    </div>
  );
}
