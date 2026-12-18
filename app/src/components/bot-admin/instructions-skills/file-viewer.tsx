import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";

/**
 * The top of an open file in a Bot's Instructions & skills, as the prototype draws it: the scope chip
 * ("Determined · applies to everyone", "Learned · shared with everyone") and the file's path, then
 * its title and a line saying where it came from, with its actions on the right.
 *
 * `tone` colors the chip: determined/ is what Bot admins wrote, learned/ what the Bot picked up.
 */
export function FileHeader({
  scope,
  tone,
  path,
  title,
  meta,
  actions,
}: {
  scope: string;
  tone: "determined" | "learned";
  path: string;
  title: string;
  meta?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-col gap-3" data-file-header={tone}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Badge
          className="font-medium"
          variant={tone === "determined" ? "in-progress" : "warning"}
        >
          {scope}
        </Badge>
        <span className="min-w-0 truncate font-mono text-muted-foreground text-xs">
          {path}
        </span>
      </div>
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-[1_1_16rem] flex-col gap-1">
          <h2 className="font-semibold text-lg [overflow-wrap:anywhere]">
            {title}
          </h2>
          {meta ? (
            <p className="text-muted-foreground text-sm">{meta}</p>
          ) : null}
        </div>
        {actions ? (
          <div className="flex flex-wrap justify-end gap-1.5">{actions}</div>
        ) : null}
      </div>
    </header>
  );
}
