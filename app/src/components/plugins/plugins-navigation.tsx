import { Link } from "@tanstack/react-router";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

/** The tabs link to the pages so bookmarks and browser history keep working. */
export function PluginsNavigation({ active }: { active: "skills" | "apps" }) {
  return (
    <nav aria-label="Plugins">
      <Tabs value={active}>
        <TabsList aria-label="Plugins">
          <TabsTrigger
            nativeButton={false}
            render={<Link to="/skills" />}
            value="skills"
          >
            Skills
          </TabsTrigger>
          <TabsTrigger
            nativeButton={false}
            render={<Link to="/connections" />}
            value="apps"
          >
            Connectors
          </TabsTrigger>
        </TabsList>
      </Tabs>
    </nav>
  );
}
