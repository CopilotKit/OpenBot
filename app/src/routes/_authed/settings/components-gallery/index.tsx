import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { ComponentPreview } from "@/components/component-preview";
import { PageShell } from "@/components/layout/page-shell";
import { SettingsItemBackground } from "@/components/settings/background";
import { Card } from "@/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@/components/ui/empty";
import { componentListQueryOptions } from "@/lib/components/queries";
import { galleryComponent } from "@/lib/copilot/gallery-registry";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { loadFailure } from "@/lib/load-failure";

/**
 * What a Bot can draw, for the person it draws for.
 *
 * The same gallery an administrator governs, with none of the governing. Published components only:
 * an unpublished one is not something any Bot can put on screen, so listing it here would describe a
 * capability nobody has.
 *
 * Each card says what the component shows in the person's words, its `summary`. Not the published
 * description: that is written for the model, names other tools and says "deployment", and was shown
 * here until a person on the personal edition read "Show what this deployment has actually been
 * doing" under Activity report. A playground component has no words but the ones its admin
 * published, so it keeps those.
 */
export const Route = createFileRoute("/_authed/settings/components-gallery/")({
  component: RouteComponent,
});

/**
 * The intro and the empty state, by edition. The team edition has an admin who publishes components
 * and decides which Bot uses which. In the personal edition every component is published when
 * OpenBot starts and every Bot can use all of them, so there is nothing to say an admin does.
 */
const WORDS = {
  team: {
    intro:
      "Browse components that Bots can display in conversations. An admin controls which components each Bot can use.",
    emptyTitle: "Nothing published yet",
    empty: "When an admin publishes a component, it will show up here.",
  },
  personal: {
    intro:
      "Browse the components your Bots can show in conversations. Every Bot can use all of them.",
    emptyTitle: "No components yet",
    empty:
      "Components show up here once OpenBot has loaded them. Check back in a moment if this stays empty.",
  },
} as const;

function RouteComponent() {
  const components = useQuery(componentListQueryOptions());
  // Until the edition is known, the team edition's words, as everywhere else that reads it.
  const edition =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition ?? "team";
  const words = WORDS[edition];
  const published = components.data?.filter((component) => component.published);

  return (
    <PageShell
      description={words.intro}
      title="Components gallery"
      width="wide"
    >
      {components.isPending ? null : components.error ? (
        <p className="mt-12 text-destructive text-sm" role="alert">
          {loadFailure(
            components.error,
            "Couldn't load components. Try again in a moment.",
          )}
        </p>
      ) : published?.length === 0 ? (
        <Empty className="mt-12 min-h-[30dvh] border border-dashed">
          <EmptyHeader>
            <EmptyTitle>{words.emptyTitle}</EmptyTitle>
            <EmptyDescription className="text-pretty">
              {words.empty}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        /*
         * Three cards a row on a desktop window, as the design lays the gallery out on the page's
         * `wide` width, two from a phone's width up, one on a phone. Each card is the design's
         * component card: its name and what it shows over a preview of it, 8px from the next.
         */
        <div className="@container mt-12 w-full">
          <div className="grid grid-cols-1 gap-2 @lg:grid-cols-2 @3xl:grid-cols-3">
            {published?.map((component) => (
              /*
               * No status dot, unlike the Admin tiles. Everything listed here is published by
               * definition, so a dot saying so would be the same mark on every tile.
               */
              <Link
                className="group/tile rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring"
                data-testid={`gallery-${component.name}`}
                key={component.name}
                params={{ name: component.name }}
                to="/settings/components-gallery/$name"
              >
                <Card className="flex h-full flex-col gap-6 p-5 text-left transition-colors group-hover/tile:bg-muted group-focus-visible/tile:border-ring">
                  <div className="flex flex-col gap-2">
                    <h4 className="line-clamp-1 font-semibold text-base">
                      {component.title}
                    </h4>
                    <p className="line-clamp-2 text-muted-foreground text-xs">
                      {galleryComponent(component.name)?.summary ??
                        component.publishedDescription}
                    </p>
                  </div>
                  <div className="relative mt-auto h-40 overflow-hidden rounded-md border border-border">
                    <SettingsItemBackground className="absolute inset-0 h-full w-full" />
                    <div className="absolute inset-0 z-10 p-3">
                      <ComponentPreview
                        kind={component.kind}
                        name={component.name}
                      />
                    </div>
                  </div>
                </Card>
              </Link>
            ))}
          </div>
        </div>
      )}
    </PageShell>
  );
}
