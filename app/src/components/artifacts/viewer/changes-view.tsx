import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { IconGitCompare, IconMinus, IconPlus } from "@/components/icons";
import { Card } from "@/components/ui/card";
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
  same: "",
  gap: "",
  file: "bg-muted font-medium text-foreground",
} as const;

/** A run of added or removed lines takes its mark once, on its first line, as the design draws it. */
const MARKS = {
  add: <IconPlus className="size-3.5 text-success" />,
  del: <IconMinus className="size-3.5 text-destructive" />,
  same: null,
  gap: null,
  file: null,
} as const;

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

  // Said as the diff's one row, on the card the changes would be on, marked 0, as the design draws
  // a version with nothing before it.
  if (version <= 1)
    return (
      <div className="p-4" data-slot="artifact-changes">
        <Card className="p-1.5">
          <p className="flex gap-1.5 bg-muted p-1.5 text-muted-foreground text-sm">
            <span aria-hidden className="w-5 shrink-0 text-center">
              0
            </span>
            This is the first version, so there's nothing earlier to compare it
            with.
          </p>
        </Card>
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
    <div className="p-4" data-slot="artifact-changes">
      {/* The whole view on one card, as the design draws it: what it's compared with, then the lines. */}
      <Card className="flex flex-col gap-1.5 p-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2 px-1.5 pt-1.5">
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
            <p className="font-semibold text-sm tabular-nums">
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
          <div className="flex items-center gap-2 p-1.5 text-muted-foreground text-sm">
            <IconGitCompare className="size-4" aria-hidden />v{version} is the
            same as v{against}.
          </div>
        ) : diff ? (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-muted-foreground text-sm">
              <tbody>
                {diff.rows.map((row, index) => {
                  // A run of lines of one kind reads as one block: 6px in at its top and foot only,
                  // its lines 20px apart, its mark on its first line.
                  const first = diff.rows[index - 1]?.kind !== row.kind;
                  const last = diff.rows[index + 1]?.kind !== row.kind;
                  const edges = cn(first && "pt-1.5", last && "pb-1.5");
                  return (
                    <tr
                      // biome-ignore lint/suspicious/noArrayIndexKey: a diff is read top to bottom and never reordered.
                      key={index}
                      className={cn(ROW_TONES[row.kind])}
                      data-change={row.kind}
                    >
                      <td
                        aria-hidden
                        className={cn(
                          "w-8 select-none pl-1.5 align-top",
                          edges,
                        )}
                      >
                        {first ? (
                          <span className="flex size-5 items-center justify-center">
                            {MARKS[row.kind]}
                          </span>
                        ) : null}
                      </td>
                      <td
                        className={cn(
                          "whitespace-pre-wrap break-words pr-1.5 leading-5",
                          edges,
                        )}
                      >
                        {row.kind === "gap" ? "⋯" : row.text || " "}
                        {row.kind === "add" ? (
                          <span className="sr-only"> (added)</span>
                        ) : null}
                        {row.kind === "del" ? (
                          <span className="sr-only"> (removed)</span>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : null}
      </Card>
    </div>
  );
}
