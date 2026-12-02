import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { IconChevronDown, IconPlus, IconSearch } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import type { PluginsProvider } from "@/lib/plugins/provider-vocabulary";
import { cn } from "@/lib/utils";

export function AppsNavigation({
  provider,
  browsing,
}: {
  provider: PluginsProvider;
  browsing?: boolean;
}) {
  const style = (active: boolean) =>
    cn(
      "border-b-2 border-transparent px-1 pb-2 text-sm font-medium text-muted-foreground",
      active && "border-foreground text-foreground",
    );
  return (
    <nav aria-label="App pages" className="mt-6 flex gap-5 border-b">
      <Link
        to="/connections"
        aria-current={!browsing ? "page" : undefined}
        className={style(!browsing)}
      >
        Your apps
      </Link>
      <Link
        to={browsePath(provider)}
        data-testid="account-browse"
        aria-current={browsing ? "page" : undefined}
        className={style(!!browsing)}
      >
        Browse apps
      </Link>
    </nav>
  );
}

function browsePath(provider: PluginsProvider) {
  return provider === "arcade"
    ? "/connections/browse/arcade"
    : "/connections/browse/composio";
}

/**
 * The toolbar's one filled button. "Add", with what can be added in a menu: an app from the
 * directory, or a custom app by its MCP address. The button used to say "Add custom MCP", which
 * named the rarer of the two and in words most people don't use.
 */
function AddMenu({ browse }: { browse: PluginsProvider | null }) {
  // With nothing to browse (on Browse apps itself, or with no directory), there is one thing to add:
  // a plain button, one press, as before.
  if (!browse) {
    return (
      <Button size="sm" render={<Link to="/connections/new" />}>
        <IconPlus data-icon="inline-start" />
        Add custom app
      </Button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button size="sm" />}>
        <IconPlus data-icon="inline-start" />
        Add
        <IconChevronDown data-icon="inline-end" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem render={<Link to={browsePath(browse)} />}>
          Browse apps
        </DropdownMenuItem>
        <DropdownMenuItem render={<Link to="/connections/new" />}>
          Custom app (MCP)
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function AppsToolbar({
  search,
  onSearch,
  mayAdd,
  browse = null,
  placeholder = "Search apps",
  children,
}: {
  search: string;
  onSearch: (value: string) => void;
  mayAdd: boolean;
  /** The directory "Add" offers to browse, where it isn't the page already open. */
  browse?: PluginsProvider | null;
  placeholder?: string;
  children?: ReactNode;
}) {
  return (
    <div className="sticky top-0 z-10 border-b bg-background py-2">
      <div className="flex items-center gap-2">
        <InputGroup className="min-w-0 flex-1 bg-card">
          <InputGroupAddon>
            <IconSearch aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            type="text"
            aria-label="Search apps"
            placeholder={placeholder}
            value={search}
            onChange={(event) => onSearch(event.target.value)}
          />
        </InputGroup>
        {mayAdd && <AddMenu browse={browse} />}
      </div>
      {children}
    </div>
  );
}
