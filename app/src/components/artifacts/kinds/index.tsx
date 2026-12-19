import type {
  ArtifactContentByKind,
  DiagramContent,
  TypedArtifactKind,
} from "@openbot/shared/artifacts/kinds";
import { IconAlertTriangle } from "@/components/icons";
import { statusFill } from "@/components/ui/status-tint";
import { Component, type ErrorInfo, type ReactNode } from "react";
import { DashboardView } from "./dashboard";
import { Diagram } from "./diagram";
import { DocumentView } from "./document";
import { SheetView } from "./sheet";
import { SlidesView } from "./slides";
import {
  ArtifactAssetsContext,
  ArtifactThemeScope,
  type AssetResolver,
  mergeThemes,
} from "./theme";
import type { KindViewProps } from "./types";

export { ArtifactChart } from "./chart";
export { DashboardView } from "./dashboard";
export { Diagram, MermaidDiagram, SvgDiagram } from "./diagram";
export { DirectiveView, DocumentView } from "./document";
export {
  type ArtifactMedium,
  ArtifactMediumContext,
  useArtifactMedium,
} from "./medium";
export { MetricFigure } from "./metric";
export { SheetView } from "./sheet";
export { SLIDE_HEIGHT, SLIDE_WIDTH, SlideCanvas, SlidesView } from "./slides";
export { ArtifactTable } from "./table";
export {
  ArtifactAssetsContext,
  ArtifactThemeScope,
  type AssetResolver,
  mergeThemes,
  themeVariables,
} from "./theme";
export type { KindViewProps } from "./types";

export function DiagramView({
  content,
  theme,
  mode,
}: KindViewProps<DiagramContent>) {
  const merged = mergeThemes(theme);
  if (mode === "thumbnail") {
    // The whole diagram, however tall or wide, fitted inside the box it is given, so a card shorter
    // than 16:9 never cuts it. Given no height, a 16:9 box as wide as the room.
    return (
      <ArtifactThemeScope className="h-full" theme={merged}>
        <div
          aria-hidden="true"
          className="pointer-events-none flex aspect-video max-h-full w-full items-center justify-center bg-background p-3 select-none"
          data-kind="diagram"
          data-mode="thumbnail"
          inert
        >
          <Diagram className="h-full w-full" content={content} fit="contain" />
        </div>
      </ArtifactThemeScope>
    );
  }
  return (
    <ArtifactThemeScope theme={merged}>
      <section
        aria-label="Diagram"
        className="w-full overflow-auto rounded-lg border border-border bg-background p-4"
        data-kind="diagram"
        data-mode="view"
      >
        <Diagram content={content} failExport />
      </section>
    </ArtifactThemeScope>
  );
}

/** A renderer that failed says so in the artifact's place, and the rest of the page carries on. */
class KindBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("Couldn't draw an artifact:", error, info.componentStack);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div
        className={`flex items-center gap-2 rounded-lg px-4 py-3 text-sm ${statusFill.warning}`}
        role="alert"
      >
        <IconAlertTriangle
          aria-hidden="true"
          className="size-4 shrink-0 text-warning"
        />
        This artifact couldn't be shown. Ask the Bot to fix it.
      </div>
    );
  }
}

export type ArtifactKindViewProps = {
  [K in TypedArtifactKind]: KindViewProps<ArtifactContentByKind[K]> & {
    kind: K;
  };
}[TypedArtifactKind] & {
  /** How `asset:<sha256>` image addresses become addresses the browser loads. */
  resolveAsset?: AssetResolver;
};

/**
 * Any typed artifact, drawn by its kind's renderer: `{ kind, content, theme?, mode }`. The
 * content is expected to have passed `parseArtifactContent`, as every saved version has.
 */
export function ArtifactKindView(props: ArtifactKindViewProps) {
  return (
    <ArtifactAssetsContext.Provider value={props.resolveAsset}>
      <KindBoundary>{renderKind(props)}</KindBoundary>
    </ArtifactAssetsContext.Provider>
  );
}

function renderKind(props: ArtifactKindViewProps): ReactNode {
  switch (props.kind) {
    case "document":
      return (
        <DocumentView
          content={props.content}
          mode={props.mode}
          theme={props.theme}
        />
      );
    case "slides":
      return (
        <SlidesView
          content={props.content}
          mode={props.mode}
          theme={props.theme}
        />
      );
    case "dashboard":
      return (
        <DashboardView
          content={props.content}
          mode={props.mode}
          theme={props.theme}
        />
      );
    case "sheet":
      return (
        <SheetView
          content={props.content}
          mode={props.mode}
          theme={props.theme}
        />
      );
    case "diagram":
      return (
        <DiagramView
          content={props.content}
          mode={props.mode}
          theme={props.theme}
        />
      );
    default:
      return null;
  }
}
