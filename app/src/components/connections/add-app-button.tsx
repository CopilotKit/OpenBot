import { Link, type LinkOptions } from "@tanstack/react-router";
import { IconPlus } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/**
 * Add app, the Apps page's one add action (`PageShell`'s `action`), filled as every list page's is.
 *
 * Named for what most people do, which is find an app in the directory, not for the rarer custom
 * MCP server. For whoever may add a custom server it opens a menu, so Add custom MCP is still one
 * press away under the name the form and a Bot's refusals use. For anybody else it is the link to
 * the directory, and with no directory it is not drawn.
 */
export function AddAppButton({
  browse,
  customServer,
}: {
  /** The broker's directory of apps, when one is set up. */
  browse?: LinkOptions;
  /** The form for an MCP server OpenBot doesn't list, when this person may add one. */
  customServer?: LinkOptions;
}) {
  const label = (
    <>
      <IconPlus />
      Add app
    </>
  );
  if (customServer)
    return (
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button size="sm" />}>
          {label}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          {browse ? (
            <DropdownMenuItem
              nativeButton={false}
              render={<Link {...browse} />}
            >
              Browse apps
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem
            nativeButton={false}
            render={<Link {...customServer} />}
          >
            Add custom MCP
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  if (!browse) return null;
  return (
    <Button render={(props) => <Link {...props} {...browse} />} size="sm">
      {label}
    </Button>
  );
}
