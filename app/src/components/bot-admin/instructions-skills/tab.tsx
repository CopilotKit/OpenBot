/*
 * STAND-IN FOR SLICE 5, DROPPED AT THE REBASE. Slice 5 owns this tab: determined/, the tree, the file
 * pane and the `file` search parameter. This copy draws only the roots it is handed, as slice 5's tab
 * draws them (a root row with its count, folders that collapse by path, the open file beside the
 * tree), so slice 9's learned/ root can be built and looked at before slice 5's tab is on main.
 */
import { useState } from "react";
import {
  IconChevronDown,
  IconChevronRight,
  IconFile,
  IconFolder,
} from "@/components/icons";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { FileTreeRoot } from "./file-tree";

export function InstructionsSkillsTab({
  extraRoots = [],
}: {
  botId: string;
  extraRoots?: FileTreeRoot[];
}) {
  const roots = extraRoots;
  const firstFile = roots
    .flatMap((root) => root.nodes)
    .find((node) => node.kind === "file")?.path;
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const [closed, setClosed] = useState<Record<string, boolean>>({});
  // A file that left the tree (forgotten, moved) opens the first one in its place.
  const open =
    chosen !== undefined &&
    roots.some((root) => root.nodes.some((node) => node.path === chosen))
      ? chosen
      : firstFile;
  const openRoot = roots.find((root) =>
    root.nodes.some((node) => node.path === open),
  );
  const hidden = (path: string) => {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++)
      if (closed[parts.slice(0, i).join("/")]) return true;
    return false;
  };
  return (
    <Card className="flex min-h-[32rem] flex-wrap overflow-hidden">
      <nav
        aria-label="Instructions and skills"
        className="flex flex-1 basis-52 flex-col gap-px border-r sm:max-w-64 bg-muted/40 p-2"
      >
        {roots.map((root) => (
          <div className="flex flex-col gap-px" key={root.id}>
            <button
              aria-expanded={!closed[root.name]}
              className="flex h-9 items-center gap-1.5 rounded-md px-2 text-left font-bold text-sm hover:bg-muted"
              onClick={() =>
                setClosed({ ...closed, [root.name]: !closed[root.name] })
              }
              type="button"
            >
              {closed[root.name] ? (
                <IconChevronRight className="size-3 text-muted-foreground" />
              ) : (
                <IconChevronDown className="size-3 text-muted-foreground" />
              )}
              <IconFolder className="size-4 text-muted-foreground" />
              <span className="flex-1 truncate">{root.name}/</span>
              <span className="font-medium text-muted-foreground text-xs tabular-nums">
                {root.count}
              </span>
            </button>
            {root.nodes
              .filter((node) => !hidden(node.path))
              .map((node) => {
                const depth = node.path.split("/").length - 1;
                const name = node.path.split("/").pop() ?? node.path;
                const isFolder = node.kind === "folder";
                return (
                  <button
                    aria-current={node.path === open ? "page" : undefined}
                    aria-expanded={isFolder ? !closed[node.path] : undefined}
                    className={cn(
                      "flex h-8 items-center gap-1.5 rounded-md pr-2 text-left text-sm hover:bg-muted",
                      isFolder && "font-semibold",
                      node.path === open && "bg-accent",
                    )}
                    key={node.path}
                    onClick={() =>
                      isFolder
                        ? setClosed({
                            ...closed,
                            [node.path]: !closed[node.path],
                          })
                        : setChosen(node.path)
                    }
                    style={{ paddingLeft: `${0.5 + depth * 1.125}rem` }}
                    type="button"
                  >
                    {isFolder ? (
                      closed[node.path] ? (
                        <IconChevronRight className="size-3 text-muted-foreground" />
                      ) : (
                        <IconChevronDown className="size-3 text-muted-foreground" />
                      )
                    ) : (
                      <span className="w-3 flex-none" />
                    )}
                    {isFolder ? (
                      <IconFolder className="size-4 flex-none text-muted-foreground" />
                    ) : (
                      <IconFile className="size-4 flex-none text-muted-foreground" />
                    )}
                    <span className="min-w-0 flex-1 truncate">
                      {name}
                      {isFolder ? "/" : ""}
                    </span>
                  </button>
                );
              })}
          </div>
        ))}
      </nav>
      <div className="flex min-w-0 flex-[999_1_24rem] flex-col gap-3 px-5 py-4">
        {open && openRoot ? openRoot.renderFile(open) : null}
      </div>
    </Card>
  );
}
