import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { IconPinFilled, IconPlus, IconStack2 } from "@/components/icons";
import { lazyPanelView } from "@/components/redesign-shell/side-panel/lazy-view";
import {
  type SidePanel,
  useSidePanel,
} from "@/components/redesign-shell/side-panel/side-panel";
import type { ArtifactSummary } from "@/lib/api/generated/model";
import {
  accessLabel,
  panelArtifactsQueryOptions,
} from "@/lib/artifacts/panel-queries";
import { artifactQueryOptions } from "@/lib/artifacts/queries";
import { kindName } from "@/lib/artifacts/words";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { failureSaid } from "@/lib/load-failure";
import { useCurrentOrganizationInWords } from "@/lib/organizations/queries";
import { kindIcon } from "../kind-icon";
import { PanelRow } from "../viewer/panel-parts";

// The viewer loads when an artifact may be opened, not with the list or its openers (lazy-view.ts).
const ArtifactViewer = lazyPanelView(
  () => import("../viewer/artifact-viewer"),
  "ArtifactViewer",
);

/*
 * ARTIFACTS IN THE NEW DESIGN'S SIDE PANEL: the person's artifacts (Pinned, then the others), one
 * Bot's (from that Bot's Artifacts row in Bot settings), and one artifact opened from either, with
 * Back to the list. The artifact itself is today's viewer, drawn the design's way in the panel.
 */

/** The panel's names, for Back and for whoever asks which panel is shown. */
export const ARTIFACTS_PANEL = "artifacts";
export const ARTIFACT_PANEL = "artifact";

/** Where a panel was opened: the conversation and the Bot's rail, or null for neither. */
type OpenedFrom = { chat?: string | null; bot?: string | null };

export type ArtifactsPanel = {
  /** Every artifact the person can open, with Back to the panel it was opened from. */
  openList: (from?: OpenedFrom) => void;
  /** One artifact, at `version` (undefined: the newest), titled `title` until its record is read. */
  openArtifact: (
    artifactId: string,
    options?: OpenedFrom & { version?: number; title?: string },
  ) => void;
};

/** The openers, for anything drawn in the new design's frame. */
export function useArtifactsPanel(): ArtifactsPanel {
  const panel = useSidePanel();
  return useMemo(() => artifactsPanel(panel), [panel]);
}

function artifactsPanel(panel: SidePanel): ArtifactsPanel {
  // Opened from another panel, it keeps that panel's conversation and Bot.
  const where = (from: OpenedFrom = {}) => ({
    chat: from.chat ?? panel.current?.chat ?? null,
    bot: from.bot ?? panel.current?.bot ?? null,
  });
  return {
    openList: (from) =>
      panel.open(
        { name: ARTIFACTS_PANEL, view: null, ...where(from) },
        "Artifacts",
        <ArtifactsList botId={null} botName={null} />,
      ),
    openArtifact: (artifactId, { version, title, ...from } = {}) => {
      // Deleted, it goes back to the list it was opened from, or closes.
      const fromPanel = panel.current !== null;
      panel.open(
        {
          name: ARTIFACT_PANEL,
          view: { screen: ARTIFACT_PANEL, arg: artifactId },
          ...where(from),
        },
        title ?? "Artifact",
        <ArtifactInPanel
          artifactId={artifactId}
          onDeleted={() => (fromPanel ? panel.back() : panel.close())}
          version={version}
        />,
        { title: <ArtifactTitle artifactId={artifactId} fallback={title} /> },
      );
    },
  };
}

/** The head's title: the artifact's own, as it is now (renamed, it follows). */
function ArtifactTitle({
  artifactId,
  fallback,
}: {
  artifactId: string;
  fallback: string | undefined;
}) {
  const artifact = useQuery(artifactQueryOptions(artifactId));
  return <>{artifact.data?.title ?? fallback ?? "Artifact"}</>;
}

/** One artifact in the panel: the version on screen is the panel's own, so Back keeps none of it. */
function ArtifactInPanel({
  artifactId,
  version: first,
  onDeleted,
}: {
  artifactId: string;
  version: number | undefined;
  onDeleted: () => void;
}) {
  const panel = useArtifactsPanel();
  const [version, setVersion] = useState(first);
  return (
    <ArtifactViewer
      artifactId={artifactId}
      fullScreen
      onDeleted={onDeleted}
      onOpenArtifact={(copy) => panel.openArtifact(copy)}
      onVersionChange={setVersion}
      place="panel"
      version={version}
    />
  );
}

/**
 * A list of artifacts, as the panel draws it. Every one the person can open (`botId` null): Pinned,
 * then Other artifacts, when any is pinned. Or one Bot's, under its name, then All artifacts: where the
 * server can't narrow the list by Bot (before `listFilters`) it would list every artifact as the
 * Bot's, so there only All artifacts is offered.
 */
export function ArtifactsList({
  botId,
  botName,
}: {
  botId: string | null;
  botName: string | null;
}) {
  const panel = useArtifactsPanel();
  const narrows =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.listFilters === true;
  const shown = botId === null || narrows;
  const me = useQuery(currentUserQueryOptions()).data?.id;
  const organization = useCurrentOrganizationInWords();
  const read = useInfiniteQuery({
    ...panelArtifactsQueryOptions({ botId }),
    enabled: shown,
  });
  const artifacts = read.data?.pages.flatMap((page) => page.artifacts) ?? [];

  const row = (artifact: ArtifactSummary) => (
    <div className="artifact-entry" key={artifact.id}>
      <PanelRow
        end={
          artifact.pinned ? (
            <IconPinFilled
              aria-label="Pinned"
              className="artifact-row-pin"
              role="img"
            />
          ) : null
        }
        icon={kindIcon(artifact.kind)}
        onClick={() =>
          panel.openArtifact(artifact.id, { title: artifact.title })
        }
        sub={`${kindName(artifact.kind)} · ${accessLabel(artifact, me, organization)}`}
        title={artifact.title}
      />
    </div>
  );

  const pinned = botId === null ? artifacts.filter((one) => one.pinned) : [];
  const sections =
    pinned.length > 0
      ? [
          { name: "Pinned", rows: pinned },
          {
            name: "Other artifacts",
            rows: artifacts.filter((one) => !one.pinned),
          },
        ]
      : [{ name: null, rows: artifacts }];

  return (
    <div className="artifact-list" data-slot="artifact-list">
      {botId !== null && narrows ? (
        <h3 className="artifact-subhead">{botName}</h3>
      ) : null}
      {!shown ? null : read.error ? (
        <p className="artifact-said" role="alert">
          {failureSaid(read.error)}
        </p>
      ) : read.isPending ? null : artifacts.length === 0 ? (
        <p className="artifact-said" data-empty="">
          {botId === null
            ? "Choose “Make this an artifact” on an answer to keep it here."
            : "Choose “Make this an artifact” on a reply to save it here."}
        </p>
      ) : (
        sections.map((section) =>
          section.rows.length === 0 ? null : (
            <section
              aria-label={section.name ?? undefined}
              key={section.name ?? "all"}
            >
              {section.name ? (
                <h3 className="artifact-subhead">{section.name}</h3>
              ) : null}
              {section.rows.map(row)}
            </section>
          ),
        )
      )}
      {read.hasNextPage ? (
        <PanelRow
          disabled={read.isFetchingNextPage}
          icon={IconPlus}
          onClick={() => void read.fetchNextPage()}
          title="Show more"
        />
      ) : null}
      {botId !== null ? (
        <div className="artifact-after">
          <PanelRow
            icon={IconStack2}
            onClick={() => panel.openList()}
            title="All artifacts"
          />
        </div>
      ) : null}
    </div>
  );
}
