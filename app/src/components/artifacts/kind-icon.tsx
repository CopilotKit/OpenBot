import {
  IconAppWindow,
  IconFileText,
  IconLayoutDashboard,
  IconPresentation,
  IconSitemap,
  IconTable,
  type TablerIcon,
} from "@tabler/icons-react";
import type { KIND_NAMES } from "@/lib/artifacts/words";

type ArtifactKind = keyof typeof KIND_NAMES;

const ICONS: Record<ArtifactKind, TablerIcon> = {
  document: IconFileText,
  slides: IconPresentation,
  dashboard: IconLayoutDashboard,
  sheet: IconTable,
  diagram: IconSitemap,
  page: IconAppWindow,
};

/** The Tabler icon for a kind. A kind this app doesn't know yet is drawn as a page. */
export function kindIcon(kind: string): TablerIcon {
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
