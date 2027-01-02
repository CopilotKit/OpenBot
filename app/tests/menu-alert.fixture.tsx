import { createRoot } from "react-dom/client";
import { IconArchive, IconPencil, IconTrash } from "@/components/icons";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

/**
 * A conversation's options as the shared menus draw them: Rename, Archive, then Delete, the one
 * destructive row. `?menu=dropdown` opens the dropdown menu at once; `?menu=context` draws the area
 * a right click opens the context menu on. A page of its own for menu-alert-browser.test.ts to
 * bundle and load; the test sets light or dark, and the new design or not, on the page's root.
 */
function Dropdown() {
  return (
    <DropdownMenu defaultOpen>
      <DropdownMenuTrigger className="rounded-md border px-3 py-1.5 text-sm">
        Options
      </DropdownMenuTrigger>
      <DropdownMenuContent aria-label="Conversation options" align="start">
        <DropdownMenuItem>
          <IconPencil aria-hidden />
          Rename
        </DropdownMenuItem>
        <DropdownMenuItem>
          <IconArchive aria-hidden />
          Archive
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem variant="destructive">
          <IconTrash aria-hidden />
          Delete group
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Context() {
  return (
    <ContextMenu>
      <ContextMenuTrigger
        className="grid h-40 w-72 place-items-center rounded-md border border-dashed text-sm text-muted-foreground"
        data-probe="context area"
      >
        Right click here
      </ContextMenuTrigger>
      <ContextMenuContent aria-label="Conversation options">
        <ContextMenuItem>
          <IconPencil aria-hidden />
          Rename
        </ContextMenuItem>
        <ContextMenuItem>
          <IconArchive aria-hidden />
          Archive
        </ContextMenuItem>
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive">
          <IconTrash aria-hidden />
          Delete group
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}

const menu = new URLSearchParams(window.location.search).get("menu");
const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <main className="min-h-svh bg-background p-6 text-foreground">
      {menu === "context" ? <Context /> : <Dropdown />}
    </main>,
  );
