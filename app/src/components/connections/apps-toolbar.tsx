import { Link } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { IconPlus, IconSearch } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import type { PluginsProvider } from "@/lib/plugins/provider-vocabulary";
import { cn } from "@/lib/utils";

export function browseAppsLink(provider: PluginsProvider | null) {
  if (!provider)
    return {
      to: "/connections" as const,
      search: { view: "catalogue" as const },
    };
  return {
    to:
      provider === "arcade"
        ? ("/connections/browse/arcade" as const)
        : ("/connections/browse/composio" as const),
  };
}

export function AppsNavigation({
  provider,
  browsing,
}: {
  provider: PluginsProvider | null;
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
        search={{}}
        aria-current={!browsing ? "page" : undefined}
        className={style(!browsing)}
      >
        Your apps
      </Link>
      <Link
        {...browseAppsLink(provider)}
        data-testid="account-browse"
        aria-current={browsing ? "page" : undefined}
        className={style(!!browsing)}
      >
        Browse apps
      </Link>
    </nav>
  );
}

export function AppsToolbar({
  search,
  onSearch,
  mayAdd,
  placeholder = "Search apps",
  children,
}: {
  search: string;
  onSearch: (value: string) => void;
  mayAdd: boolean;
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
        {mayAdd && (
          <Button render={<Link to="/connections/new" />}>
            <IconPlus />
            Add custom MCP
          </Button>
        )}
      </div>
      {children}
    </div>
  );
}
