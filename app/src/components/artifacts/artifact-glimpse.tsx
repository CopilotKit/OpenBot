import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { artifactVersionQueryOptions } from "@/lib/artifacts/queries";
import { sourceFiles } from "@/lib/artifacts/source";
import { KindIcon } from "./kind-icon";
import { ArtifactPreview } from "./viewer/artifact-preview";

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
 * The top of one version, drawn at half size and cut off at the box's height, fading out at the
 * bottom: the artifact itself, not a picture of it, so it follows light and dark. Read only once it
 * nears the screen, so a long list reads only what is looked at.
 *
 * A page is not run here: it shows a browser's outline around its kind, and the start of its code
 * when there is one to show.
 */
export function ArtifactGlimpse({
  artifactId,
  kind,
  version,
  title,
  link,
  excerpt,
  className = "h-36",
}: {
  artifactId: string;
  kind: string;
  version: number;
  title: string;
  link: string;
  excerpt?: string | null;
  className?: string;
}) {
  const { ref, near } = useNear<HTMLDivElement>();
  const page = kind === "page";
  const content = useQuery({
    ...artifactVersionQueryOptions(artifactId, version),
    enabled: near && !page,
  });
  return (
    <div
      aria-hidden
      className={`relative overflow-hidden bg-background ${className}`}
      data-slot="artifact-glimpse"
      ref={ref}
    >
      {!page && content.data ? (
        <div
          className="pointer-events-none w-[200%] origin-top-left scale-50 select-none"
          inert
        >
          <ArtifactPreview
            content={content.data.content}
            files={sourceFiles(kind, content.data.content)}
            kind={kind}
            link={link}
            title={title}
            version={version}
          />
        </div>
      ) : page ? (
        <div className="flex h-full flex-col gap-2 p-4">
          <div className="flex items-center gap-1.5">
            <span className="size-2 rounded-full bg-muted-foreground/30" />
            <span className="size-2 rounded-full bg-muted-foreground/30" />
            <span className="size-2 rounded-full bg-muted-foreground/30" />
            <span className="ml-2 h-2 flex-1 rounded-full bg-muted" />
          </div>
          <div className="grid flex-1 place-items-center rounded-md bg-muted">
            <KindIcon className="size-8 text-muted-foreground" kind={kind} />
          </div>
          {excerpt ? (
            <p className="truncate font-mono text-muted-foreground text-xs">
              {excerpt}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="grid h-full place-items-center">
          <KindIcon className="size-8 text-muted-foreground/40" kind={kind} />
        </div>
      )}
      <div className="absolute inset-x-0 bottom-0 h-12 bg-linear-to-t from-background to-transparent" />
    </div>
  );
}
