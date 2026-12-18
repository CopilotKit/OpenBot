import type { ReactNode } from "react";
import {
  IconChevronDown,
  IconChevronRight,
  IconFile,
  IconFolder,
} from "@/components/icons";
import { cn } from "@/lib/utils";

/**
 * One row of a Bot's Instructions & skills tree: a folder or a file, by its whole path, root
 * included ("determined/skills/pipeline-review/SKILL.md"). A root lists its folders and files only,
 * never a row for itself.
 */
export type FileTreeNode = { path: string; kind: "folder" | "file" };

/**
 * One top folder of the tree: determined/ (this slice), learned/ (slice 9, through `extraRoots`).
 * The tab draws its row from `name` and `count` (how many files it holds), then its `nodes` in the
 * order given, and asks `renderFile` for the right-hand side when one of its files is open.
 */
export type FileTreeRoot = {
  id: string;
  name: string;
  count: number;
  nodes: FileTreeNode[];
  renderFile: (path: string) => ReactNode;
};

/** A row's name: the last part of its path, a folder's with a trailing slash. */
function nameOf(path: string, kind: FileTreeNode["kind"]) {
  const name = path.split("/").pop() ?? path;
  return kind === "folder" ? `${name}/` : name;
}

/** Whether a folder above `path` is closed, so the row isn't drawn. */
function hidden(path: string, closed: ReadonlySet<string>) {
  const parts = path.split("/");
  for (let at = 1; at < parts.length; at++)
    if (closed.has(parts.slice(0, at).join("/"))) return true;
  return false;
}

/**
 * The tree, as the prototype draws it: each root's row with its count, then its folders and files,
 * indented by depth. A folder opens and closes by its path; a file opens on the right. Every row is a
 * real button, so the keyboard reaches it, and the open file is marked `aria-current`.
 */
export function FileTree({
  label,
  roots,
  selected,
  closed,
  onToggle,
  onSelect,
  footer,
}: {
  label: string;
  roots: readonly FileTreeRoot[];
  selected: string | undefined;
  closed: ReadonlySet<string>;
  onToggle: (path: string) => void;
  onSelect: (path: string) => void;
  footer?: ReactNode;
}) {
  return (
    <nav
      aria-label={label}
      className="flex min-w-0 flex-[1_1_17rem] flex-col gap-px border-border border-b p-2 sm:max-w-80 sm:border-r sm:border-b-0"
    >
      {roots.map((root, index) => {
        const open = !closed.has(root.name);
        return (
          <div
            className={cn("flex flex-col gap-px", index > 0 && "mt-2")}
            key={root.id}
          >
            <TreeRow
              depth={0}
              expanded={open}
              kind="root"
              name={`${root.name}/`}
              onClick={() => onToggle(root.name)}
              path={root.name}
              trailing={
                <span className="text-muted-foreground text-xs tabular-nums">
                  {root.count}
                </span>
              }
            />
            {root.nodes
              .filter((node) => !hidden(node.path, closed))
              .map((node) => {
                const depth = node.path.split("/").length - 1;
                return node.kind === "folder" ? (
                  <TreeRow
                    depth={depth}
                    expanded={!closed.has(node.path)}
                    key={node.path}
                    kind="folder"
                    name={nameOf(node.path, "folder")}
                    onClick={() => onToggle(node.path)}
                    path={node.path}
                  />
                ) : (
                  <TreeRow
                    current={selected === node.path}
                    depth={depth}
                    key={node.path}
                    kind="file"
                    name={nameOf(node.path, "file")}
                    onClick={() => onSelect(node.path)}
                    path={node.path}
                  />
                );
              })}
          </div>
        );
      })}
      {footer}
    </nav>
  );
}

function TreeRow({
  kind,
  name,
  depth,
  expanded,
  current,
  path,
  trailing,
  onClick,
}: {
  kind: "root" | "folder" | "file";
  name: string;
  depth: number;
  expanded?: boolean;
  current?: boolean;
  path?: string;
  trailing?: ReactNode;
  onClick: () => void;
}) {
  const Chevron = expanded ? IconChevronDown : IconChevronRight;
  return (
    <button
      aria-current={current ? "page" : undefined}
      aria-expanded={kind === "file" ? undefined : expanded}
      className={cn(
        "flex min-h-9 w-full min-w-0 items-center gap-1.5 rounded-md pr-2 text-left text-sm outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring",
        kind === "root" && "font-semibold",
        kind === "folder" && "font-medium",
        current && "bg-muted font-medium",
      )}
      data-tree-path={path}
      onClick={onClick}
      // The indent is the row's depth in the tree, a step of the spacing scale per level.
      style={{
        paddingInlineStart: `calc(var(--spacing) * ${2 + depth * 4.5})`,
      }}
      type="button"
    >
      {kind === "file" ? (
        <>
          <span aria-hidden className="w-3 shrink-0" />
          <IconFile
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground"
          />
        </>
      ) : (
        <>
          <Chevron
            aria-hidden
            className="size-3 shrink-0 text-muted-foreground"
          />
          <IconFolder
            aria-hidden
            className="size-4 shrink-0 text-muted-foreground"
          />
        </>
      )}
      <span className="min-w-0 flex-1 truncate">{name}</span>
      {trailing}
    </button>
  );
}
