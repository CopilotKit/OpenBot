import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { IconGitCompare } from "@/components/icons";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { statusFill } from "@/components/ui/status-tint";
import { artifactVersionQueryOptions } from "@/lib/artifacts/queries";
import {
  type SourceFile,
  sourceFiles,
  versionDiff,
} from "@/lib/artifacts/source";
import { failureSaid } from "@/lib/load-failure";
import { cn } from "@/lib/utils";

const ROW_TONES = {
  add: "bg-success/10",
  del: statusFill.destructive,
  same: "text-muted-foreground",
  gap: "text-muted-foreground",
  file: "bg-muted font-medium",
} as const;

const MARKS = { add: "+", del: "-", same: " ", gap: "", file: "" } as const;

/**
 * What changed between the version on screen and an earlier one, line by line: added lines on the
 * success tint, removed ones on the destructive tint, three lines of context around each change.
 * Any earlier version can be chosen; the one just before is the default.
 */
export function ChangesView({
  artifactId,
  kind,
  version,
  files,
  against,
  onAgainstChange,
}: {
  artifactId: string;
  kind: string;
  version: number;
  files: readonly SourceFile[];
  /** The earlier version compared with. */
  against: number;
  onAgainstChange: (version: number) => void;
}) {
  const id = useId();
  const earlier = useQuery({
    ...artifactVersionQueryOptions(artifactId, against),
    enabled: against >= 1 && against < version,
  });

  // Said as a diff's one row, in the diff's own frame, as the design draws a version with nothing
  // before it: the same place the changes would be.
  if (version <= 1)
    return (
      <div className="p-4" data-slot="artifact-changes">
        <div className="overflow-hidden rounded-lg border border-border bg-background">
          <p className="bg-muted px-3 py-1 text-muted-foreground text-xs leading-relaxed">
            This is the first version, so there's nothing earlier to compare it
            with.
          </p>
        </div>
      </div>
    );

  const choices = Array.from(
    { length: version - 1 },
    (_, index) => version - 1 - index,
  );
  const diff = earlier.data
    ? versionDiff(sourceFiles(kind, earlier.data.content), files)
    : null;

  return (
    <div className="flex flex-col gap-3 p-4" data-slot="artifact-changes">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <label className="text-muted-foreground text-xs" htmlFor={id}>
            Compared with
          </label>
          <Select
            items={Object.fromEntries(
              choices.map((one) => [String(one), `v${one}`]),
            )}
            onValueChange={(value) => {
              if (typeof value === "string") onAgainstChange(Number(value));
            }}
            value={String(against)}
          >
            <SelectTrigger className="w-24" id={id} size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {choices.map((one) => (
                <SelectItem key={one} value={String(one)}>
                  v{one}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {diff ? (
          <p className="text-xs tabular-nums">
            <span aria-hidden className="text-success">
              +{diff.added}
            </span>{" "}
            <span aria-hidden className="text-destructive">
              -{diff.removed}
            </span>
            <span className="sr-only">
              {diff.added} lines added, {diff.removed} removed
            </span>
          </p>
        ) : null}
      </div>
      {earlier.isPending ? null : earlier.error ? (
        <p className="text-destructive text-sm" role="alert">
          {failureSaid(earlier.error)}
        </p>
      ) : diff && diff.rows.length === 0 ? (
        <div className="flex items-center gap-2 text-muted-foreground text-sm">
          <IconGitCompare className="size-4" aria-hidden />v{version} is the
          same as v{against}.
        </div>
      ) : diff ? (
        <div className="overflow-x-auto rounded-lg border border-border bg-background">
          <table className="w-full border-collapse font-mono text-xs leading-relaxed">
            <tbody>
              {diff.rows.map((row, index) => (
                <tr
                  // biome-ignore lint/suspicious/noArrayIndexKey: a diff is read top to bottom and never reordered.
                  key={index}
                  className={cn(ROW_TONES[row.kind])}
                  data-change={row.kind}
                >
                  <td
                    aria-hidden
                    className={cn(
                      "w-6 select-none px-2 text-center align-top",
                      row.kind === "add" && "text-success",
                      row.kind === "del" && "text-destructive",
                    )}
                  >
                    {MARKS[row.kind]}
                  </td>
                  <td className="whitespace-pre-wrap break-words py-px pr-3">
                    {row.kind === "gap" ? "⋯" : row.text || " "}
                    {row.kind === "add" ? (
                      <span className="sr-only"> (added)</span>
                    ) : null}
                    {row.kind === "del" ? (
                      <span className="sr-only"> (removed)</span>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
