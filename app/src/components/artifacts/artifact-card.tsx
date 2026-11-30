import { IconArrowUpRight } from "@tabler/icons-react";
import { useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { ArtifactSnapshot } from "@/lib/artifacts/card";
import { kindName } from "@/lib/artifacts/words";
import { KindIcon } from "./kind-icon";

/**
 * An artifact a Bot made or changed, as it sits in the conversation: what it is, which version this
 * turn made, and Open.
 *
 * STANDS IN FOR THE VIEWER'S CARD. The viewer draws this card with a glimpse of the version itself
 * and keeps it in step with the artifact (`components/artifacts/artifact-card.tsx` there, with these
 * same props). This one draws from the tool's answer alone, with the same anatomy, so the tool cards
 * can be built and checked before the viewer lands, and the viewer's replaces it with nothing else
 * changing.
 *
 * PINNED TO ITS VERSION. Drawn from the tool's result (`artifactSnapshotOf`), so a reopened
 * conversation draws the version that turn made. Open opens the viewer beside the conversation on
 * that version.
 */
export function ArtifactCard({
  artifact,
  onOpen,
}: {
  artifact: ArtifactSnapshot;
  /** What Open does. By default, the viewer opens in the panel beside the conversation. */
  onOpen?: (artifact: ArtifactSnapshot) => void;
}) {
  const navigate = useNavigate();
  const open = () => {
    if (onOpen) return onOpen(artifact);
    void navigate({
      to: ".",
      search: (previous: Record<string, unknown>) => ({
        ...previous,
        artifact: artifact.id,
        artifactVersion: artifact.version,
        settings: undefined,
        watch: undefined,
        details: undefined,
      }),
    } as never);
  };

  return (
    <Card
      className="group/artifact my-2 w-full max-w-md overflow-hidden rounded-xl transition-colors hover:border-ring/60"
      data-slot="artifact-card"
    >
      <button
        aria-label={`Open ${artifact.title}, version ${artifact.version}`}
        className="block w-full cursor-pointer text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        onClick={open}
        type="button"
      >
        <div
          aria-hidden
          className="relative flex h-24 flex-col gap-2 overflow-hidden bg-background p-4"
          data-slot="artifact-card-glimpse"
        >
          <div className="grid flex-1 place-items-center rounded-md bg-muted/60">
            <KindIcon
              className="size-8 text-muted-foreground/60"
              kind={artifact.kind}
            />
          </div>
        </div>
      </button>
      <div className="flex items-center gap-3 border-border border-t p-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-md bg-background text-muted-foreground ring-1 ring-border">
          <KindIcon className="size-4" kind={artifact.kind} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-sm" title={artifact.title}>
            {artifact.title}
          </p>
          <p className="truncate text-muted-foreground text-xs">
            {kindName(artifact.kind)} · v{artifact.version}
            {artifact.restoredFrom
              ? ` · Restored v${artifact.restoredFrom}`
              : null}
            {artifact.note ? ` · ${artifact.note}` : null}
          </p>
        </div>
        <Button onClick={open} size="sm" variant="outline">
          Open
          <IconArrowUpRight data-icon="inline-end" />
        </Button>
      </div>
    </Card>
  );
}
