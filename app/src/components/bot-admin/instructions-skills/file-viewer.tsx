/*
 * STAND-IN FOR SLICE 5, DROPPED AT THE REBASE: the header every file in the tab opens with, under the
 * name and props slice 5's builder gave slice 9. Slice 5's own file replaces this one.
 */
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";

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
    <header className="flex flex-col gap-3">
      <div className="flex min-w-0 items-center gap-2">
        <Badge variant={tone === "learned" ? "warning" : "in-progress"}>
          {scope}
        </Badge>
        <span className="min-w-0 truncate font-mono text-muted-foreground text-xs">
          {path}
        </span>
      </div>
      <div className="flex flex-wrap items-start gap-3">
        <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
          <h2 className="font-semibold text-lg">{title}</h2>
          {meta ? (
            <div className="text-muted-foreground text-sm">{meta}</div>
          ) : null}
        </div>
        {actions ? (
          <div className="flex flex-wrap justify-end gap-1.5">{actions}</div>
        ) : null}
      </div>
    </header>
  );
}
