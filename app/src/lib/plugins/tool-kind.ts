/**
 * What kind of action a connector's tool is, in the three words every list of its tools uses: it
 * reads, it changes things, or it deletes things.
 *
 * From the connector's own classification (`AppTool.effect` and `AppTool.destructive`), never from
 * the tool's name: anything not known to be a read is a write, and a tool the connector warns
 * deletes or destroys something is a delete, which is a write too. Claude's connector settings split
 * tools the same way, read-only and write/delete (support.claude.com/en/articles/11176164, read
 * 29 Dec 2026).
 *
 * FOUND IN DOGFOODING (20 Dec 2026, OB-DESIGN-8): with only "reads" and "changes things", adding an
 * emoji and deleting a project read the same, and a person couldn't tell what they were turning on.
 */
export type ToolKind = "read" | "write" | "delete";

export function toolKind(tool: {
  effect: string;
  destructive?: boolean;
}): ToolKind {
  if (tool.destructive) return "delete";
  return tool.effect === "read" ? "read" : "write";
}

/** The word beside the tool on every row. */
export const TOOL_KIND_LABEL: Record<ToolKind, string> = {
  read: "reads",
  write: "changes things",
  delete: "deletes things",
};

/** The label's ink: muted for a read, the warning for a change, the destructive red for a delete. */
export const TOOL_KIND_INK: Record<ToolKind, string> = {
  read: "text-muted-foreground",
  write: "text-warning",
  delete: "text-destructive",
};

/** One sentence on what that kind of tool can do, in the connector's name. */
export function toolKindSaid(kind: ToolKind, connector: string): string {
  switch (kind) {
    case "read":
      return `Looks things up in ${connector}. It doesn't change anything there.`;
    case "write":
      return `Can create or change things in ${connector}.`;
    case "delete":
      return `${connector} says this can delete or destroy things. What it deletes may not come back.`;
  }
}
