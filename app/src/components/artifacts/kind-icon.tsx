import {
  IconAppWindow,
  IconFileText,
  IconLayoutDashboard,
  IconPresentation,
  IconSitemap,
  IconTable,
  type Icon,
} from "@/components/icons";
import type { ArtifactKind } from "@/lib/artifacts/queries";

const ICONS: Record<ArtifactKind, Icon> = {
  document: IconFileText,
  slides: IconPresentation,
  dashboard: IconLayoutDashboard,
  sheet: IconTable,
  diagram: IconSitemap,
  page: IconAppWindow,
};

/** The Tabler icon for a kind. A kind this app doesn't know yet is drawn as a page. */
export function kindIcon(kind: string): Icon {
  return ICONS[kind as ArtifactKind] ?? IconAppWindow;
}

export function KindIcon({
  kind,
  className,
}: {
  kind: string;
  className?: string;
}) {
  const Icon = kindIcon(kind);
  return <Icon aria-hidden className={className} />;
}
