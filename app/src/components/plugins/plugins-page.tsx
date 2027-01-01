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
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { cn } from "@/lib/utils";
import { PluginsNavigation } from "./plugins-navigation";

export function PluginsPage({
  active,
  add,
  children,
  onSearch,
  search,
  toolbarRef,
}: {
  active: "skills" | "apps";
  add?: ReactNode;
  children: ReactNode;
  onSearch: (value: string) => void;
  search: string;
  toolbarRef?: Ref<HTMLDivElement>;
}) {
  const searchLabel =
    active === "skills" ? "Search skills" : "Search connectors";
  const addLabel = active === "skills" ? "Add skill" : "Add connector";
  /*
   * The new design has no Plugins: Connectors is Settings' own section and Skills is opened from
   * Every Bot, each under its own name, with Settings' navigation in place of the tabs. Each draws
   * its adding as rows in its list (Connectors' Add connector over the accounts, Skills' New skill
   * and Upload skill under Every Bot), so the toolbar's menu is left out there, and the search
   * takes the toolbar's whole width.
   */
  const drawn = useRedesignDrawn();
  const title = drawn
    ? active === "skills"
      ? "Skills"
      : "Connectors"
    : "Plugins";
  const addHere = add && !drawn;
  return (
    <PageShell
      action={drawn ? undefined : <PluginsNavigation active={active} />}
      className="@container"
      stableGutter
      title={title}
    >
      <div
        className={cn(
          "sticky top-0 z-10 grid items-center gap-2 bg-background py-2",
          addHere ? "grid-cols-[minmax(0,1fr)_8rem]" : "grid-cols-1",
        )}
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
        {addHere && (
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
