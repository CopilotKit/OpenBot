import { Link } from "@tanstack/react-router";
import type { ReactNode, Ref } from "react";
import { IconChevronDown, IconSearch } from "@/components/icons";
import { PageShell } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { InputGroupAddon } from "@/components/ui/input-group";
import { SearchInput } from "@/components/ui/search-input";
import { PluginsNavigation } from "./plugins-navigation";

export function PluginsPage({
  active,
  add,
  children,
  description,
  onSearch,
  search,
  toolbarRef,
}: {
  active: "skills" | "apps";
  add?: ReactNode;
  children: ReactNode;
  /** One sentence under the heading, for the tab that needs one. */
  description?: ReactNode;
  onSearch: (value: string) => void;
  search: string;
  toolbarRef?: Ref<HTMLDivElement>;
}) {
  const searchLabel =
    active === "skills" ? "Search skills" : "Search connectors";
  const addLabel = active === "skills" ? "Add skill" : "Add connector";
  return (
    <PageShell
      action={<PluginsNavigation active={active} />}
      className="@container"
      description={description}
      stableGutter
      title={active === "apps" ? "Connectors" : "Plugins"}
    >
      <div
        className="sticky top-0 z-10 grid grid-cols-[minmax(0,1fr)_8rem] items-center gap-2 bg-background py-2"
        ref={toolbarRef}
      >
        <SearchInput
          aria-label={searchLabel}
          className="min-w-0"
          placeholder={searchLabel}
          value={search}
          onChange={(event) => onSearch(event.target.value)}
        >
          <InputGroupAddon>
            <IconSearch aria-hidden="true" />
          </InputGroupAddon>
        </SearchInput>
        {add && (
          <DropdownMenu>
            <DropdownMenuTrigger render={<Button size="sm" />}>
              {addLabel} <IconChevronDown />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuGroup>{add}</DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
      {children}
    </PageShell>
  );
}

export function AddCustomMcpItem() {
  return (
    <DropdownMenuItem render={<Link to="/connections/new" />}>
      Add custom MCP connector
    </DropdownMenuItem>
  );
}
