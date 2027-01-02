import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { AdminComponentPreview } from "@/components/component-preview";
import { IconChevronRight, IconLayoutGrid, IconPlus } from "@/components/icons";
import {
  PageAddButton,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { SettingsItemBackground } from "@/components/settings/background";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { componentListQueryOptions } from "@/lib/components/queries";
import { loadFailure } from "@/lib/load-failure";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { cn } from "@/lib/utils";
import { NotReadYet } from "@/lib/value-unknown";

/**
 * The gallery of compiled components. Governance for any one of them is its own page, because a
 * component carries per-Bot grants, per-function grants and an editable description — more than a
 * tile can hold.
 */
export const Route = createFileRoute("/_authed/admin/components/")({
  component: RouteComponent,
});

function RouteComponent() {
  const components = useQuery(componentListQueryOptions());
  const drawn = useRedesignDrawn();

  /*
   * THE NEW DESIGN'S UI COMPONENTS (scene "ui-components"): one sentence, then one list whose first
   * row is New UI component, each component a row saying Published or Draft, opening its page.
   */
  if (drawn)
    return (
      <PageShell title="UI components">
        <p className="text-muted-foreground text-sm">
          Choose which components each Bot can display. Published components are
          available to all Bots by default.
        </p>
        {components.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {loadFailure(
              components.error,
              "Couldn't load components. Try again in a moment.",
            )}
          </p>
        ) : null}
        <PageSection>
          <PageRows>
            <Item render={<Link to="/admin/components/new" />} size="sm">
              <ItemMedia variant="icon">
                <IconPlus className="size-4" />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>New UI component</ItemTitle>
              </ItemContent>
            </Item>
            {components.data?.map((component) => (
              <Item
                data-testid={`component-${component.name}`}
                key={component.name}
                render={
                  <Link
                    params={{ name: component.name }}
                    to="/admin/components/$name"
                  />
                }
                size="sm"
              >
                <ItemMedia variant="icon">
                  <IconLayoutGrid className="size-4" />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{component.title}</ItemTitle>
                  <ItemDescription>
                    {component.published
                      ? component.hasUnpublishedChanges
                        ? "Published · Draft changes"
                        : "Published"
                      : "Draft"}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </ItemActions>
              </Item>
            ))}
          </PageRows>
        </PageSection>
      </PageShell>
    );

  return (
    <PageShell
      action={
        <PageAddButton link={{ to: "/admin/components/new" }}>
          New UI component
        </PageAddButton>
      }
      description="Choose which components each Bot can display. Published components are available to all Bots by default. Changes and blocked requests appear in Activity."
      title="UI components"
    >
      {/*
       * Pending, error, empty, rows — in that order. Pending draws nothing rather than a
       * placeholder, and it has to come first: the empty sentence would otherwise stand there
       * asserting there are no components for as long as the fetch takes.
       */}
      {components.isPending ? (
        <NotReadYet
          className="mt-12"
          loading="Loading components"
          read={components}
          said="Couldn't load components. Try again in a moment."
        />
      ) : components.error ? (
        <p className="mt-12 text-destructive text-sm" role="alert">
          {loadFailure(
            components.error,
            "Couldn't load components. Try again in a moment.",
          )}
        </p>
      ) : components.data?.length === 0 ? (
        <Empty className="mt-12 min-h-[30dvh] border border-dashed">
          <EmptyHeader>
            <EmptyTitle>No components yet</EmptyTitle>
            <EmptyDescription className="text-pretty">
              Components your Bots can use will show here.
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="mt-12 grid w-full grid-cols-1 gap-4 md:grid-cols-2">
          {components.data?.map((component) => (
            /*
             * A real link rather than a button, so a component can be opened in a new tab the way
             * anything else addressable can. Its name comes from the title and description below:
             * the preview is `aria-hidden`, so nothing inside it reaches the accessible name.
             */
            <Link
              className="flex aspect-square flex-col overflow-hidden rounded-lg border border-border bg-card text-left outline-none transition-colors hover:border-ring focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
              data-testid={`component-${component.name}`}
              key={component.name}
              params={{ name: component.name }}
              to="/admin/components/$name"
            >
              <div className="min-h-28 p-4">
                <div className="flex flex-row items-center gap-2">
                  <div
                    className={cn("inline-block size-1.5 rounded-full", {
                      "bg-muted-foreground": !component.published,
                      "bg-success": component.published,
                    })}
                  />
                  <h4 className="line-clamp-1 font-medium text-sm">
                    {component.title}
                  </h4>
                </div>
                <p className="mt-2 line-clamp-2 text-muted-foreground text-xs">
                  {component.draftDescription}
                </p>
              </div>
              <div className="relative flex-1">
                {/*
                 * The artwork is sized explicitly. Left to itself it carries a viewBox and no width
                 * or height, which resolves to the full width and a height derived from its 3:2
                 * ratio — taller than this box, and `overflow-hidden` clips at the border rather
                 * than the padding, so it escaped the inset and met the tile's corners square.
                 * `slice` crops it to whatever shape it is given instead.
                 */}
                <div className="absolute top-0 left-0 h-full w-full p-3">
                  <SettingsItemBackground className="h-full w-full rounded-md" />
                </div>
                <div className="absolute top-0 left-0 z-10 h-full w-full p-3">
                  <AdminComponentPreview
                    kind={component.kind}
                    name={component.name}
                  />
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </PageShell>
  );
}
