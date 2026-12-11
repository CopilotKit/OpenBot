import { Link } from "@tanstack/react-router";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

/**
 * The Bots page's tabs: Your Bots, and Templates, the library a new Bot can start from. Laid out as
 * the Apps page lays out Your apps and Browse apps (`AppsNavigation`): each tab is a page of its
 * own, with an address, so a template can be linked to and Back returns to the tab it was opened
 * from. Drawn as the design draws them: the tabs' own segmented look, the chosen one raised on the
 * muted track.
 */
export function BotsNavigation({ templates }: { templates: boolean }) {
  return (
    <nav aria-label="Bot pages" className="flex items-center gap-2">
      <Tabs value={templates ? "templates" : "yours"}>
        <TabsList>
          <TabsTrigger
            nativeButton={false}
            render={
              <Link
                activeOptions={{ exact: true }}
                aria-current={templates ? undefined : "page"}
                search={{}}
                to="/bots"
              />
            }
            value="yours"
          >
            Your Bots
          </TabsTrigger>
          <TabsTrigger
            nativeButton={false}
            render={
              <Link
                aria-current={templates ? "page" : undefined}
                search={{}}
                to="/bots/templates"
              />
            }
            value="templates"
          >
            Templates
          </TabsTrigger>
        </TabsList>
      </Tabs>
    </nav>
  );
}
