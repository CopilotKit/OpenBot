import type { PageItem } from "@openbot/shared/connector-results";
import { IconFileText } from "@/components/icons";
import {
  CardRow,
  CardRows,
  ConnectorCardFrame,
  Details,
  keyed,
  shortWhen,
} from "./parts";

/** Pages and docs as Notion, Confluence and Google Docs list them: each title, and when it last changed. */
export function PagesCard({
  appId,
  appName,
  items,
  changed,
}: {
  appId: string;
  appName: string;
  items: readonly PageItem[];
  changed: boolean;
}) {
  return (
    <ConnectorCardFrame
      appId={appId}
      appName={appName}
      changed={changed}
      title={`${items.length} ${items.length === 1 ? "page" : "pages"}`}
    >
      <CardRows>
        {keyed(items).map(([key, page]) => (
          <CardRow
            className="items-center"
            href={page.link}
            key={key}
            name={page.title}
          >
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
              <IconFileText aria-hidden className="size-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">
                {page.title}
              </span>
              <Details
                parts={[page.edited ? `Edited ${shortWhen(page.edited)}` : ""]}
              />
            </span>
          </CardRow>
        ))}
      </CardRows>
    </ConnectorCardFrame>
  );
}
