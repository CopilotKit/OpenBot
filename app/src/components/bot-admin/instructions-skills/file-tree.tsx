/*
 * STAND-IN FOR SLICE 5, DROPPED AT THE REBASE. Slice 5 owns the Instructions and skills tab, its tree
 * and determined/. These are the exact shapes its builder gave slice 9 to plug learned/ into, so the
 * learned/ root builds and can be looked at before slice 5's files are on main.
 */
import type { ReactNode } from "react";

/** One row of the tree. `path` includes its root: "learned/global/Score deal risk/SKILL.md". */
export type FileTreeNode = { path: string; kind: "folder" | "file" };

/**
 * A root of the tree beside determined/. The tab draws the root row from `name` and `count` (the
 * number of files), the folder and file rows from `nodes`, owns which file is open, and calls
 * `renderFile(path)` for the pane beside the tree.
 */
export type FileTreeRoot = {
  id: string;
  name: string;
  count: number;
  nodes: FileTreeNode[];
  renderFile: (path: string) => ReactNode;
};
