import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import {
  PageCard,
  PageRows,
  PageSection,
  PageShell,
  WHOLE_ROWS,
} from "@/components/layout/page-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import {
  resetChiefOfStaffInstructionsMutationOptions,
  updateChiefOfStaffInstructionsMutationOptions,
} from "@/lib/chief-of-staff/mutations";
import {
  chiefOfStaffInstructionsQueryOptions,
  chiefOfStaffVersionsQueryOptions,
  type InstructionVersion,
} from "@/lib/chief-of-staff/queries";
import { type Failure, failureSaid, loadFailure } from "@/lib/load-failure";
import { relativeTime } from "@/lib/relative-time";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

/** The most the server keeps (the API's `maxLength`). */
export const INSTRUCTIONS_LIMIT = 20_000;

const SOURCE_NAMES: Record<string, string> = {
  default: "Default",
  edited: "Edited",
  reset: "Reset to default",
};

/**
 * The Chief of Staff's instructions: how it decides what needs the person and how it says it. The
 * box to change them, Reset to default, and every version saved, newest first, any of which can be
 * put back in the box to save again. Saving and resetting each add a version, so nothing is lost.
 */
export function ChiefOfStaffInstructionsPage() {
  return (
    <PageShell
      className={WHOLE_ROWS}
      backButton={{
        label: "Chief of Staff settings",
        linkProps: { to: "/chief-of-staff/settings" },
      }}
      description="How your Chief of Staff decides what needs you, and how it tells you."
      learnMore="Every save is kept as a version. Reset to default puts back OpenBot's current instructions, as a new version, so you can always go back."
      title="Instructions"
    >
      <InstructionsEditor />
    </PageShell>
  );
}

/**
 * The box, Reset to default and Save, and the history under them, for a page to frame: the Chief of
 * Staff's own, and Checks across Bots → What matters to you, which reads them only once there is a
 * coordinator to read them from (`enabled`), since the server makes one on a read.
 */
export function InstructionsEditor({
  enabled = true,
  label = "Instructions",
  historyTitle = "History",
}: {
  enabled?: boolean;
  /** The box's accessible name. */
  label?: string;
  /** The title over the versions saved. */
  historyTitle?: string;
}) {
  const stored = useQuery({
    ...chiefOfStaffInstructionsQueryOptions(),
    enabled,
  });
  const versions = useQuery({ ...chiefOfStaffVersionsQueryOptions(), enabled });
  const save = useMutation(
    updateChiefOfStaffInstructionsMutationOptions(queryClient),
  );
  const reset = useMutation(
    resetChiefOfStaffInstructionsMutationOptions(queryClient),
  );
  const [draft, setDraft] = useState<string | null>(null);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  /*
   * The box follows what is stored until somebody types (see standing-instructions.tsx): copied in
   * once, it froze, and a save from a stale tab wrote the old text back over a newer version.
   */
  const text = draft ?? stored.data?.text ?? "";
  const over = text.trim().length > INSTRUCTIONS_LIMIT;
  const unchanged = stored.data !== undefined && text === stored.data.text;
  const busy = save.isPending || reset.isPending;

  const settle = (word: string) => ({
    onError: (thrown: Error) => setProblem(thrown),
    // What was stored is the read the save just set; unedited again, the box follows it.
    onSuccess: () => {
      setDraft(null);
      setSaved(word);
    },
  });
  const start = () => {
    setProblem(null);
    setSaved(null);
  };

  return (
    <>
      <PageSection>
        {stored.isPending ? (
          <NotReadYet
            loading="Loading the instructions"
            read={stored}
            said="Couldn't load the instructions. Try again in a moment."
          />
        ) : stored.error ? (
          <p className="text-destructive text-sm" role="alert">
            {loadFailure(
              stored.error,
              "Couldn't load the instructions. Try again in a moment.",
            )}
          </p>
        ) : (
          <PageCard
            footer={
              <>
                <Button
                  disabled={busy || stored.data.isDefault}
                  onClick={() => {
                    start();
                    reset.mutate(undefined, settle("Reset to default"));
                  }}
                  variant="outline"
                >
                  {reset.isPending ? "Resetting…" : "Reset to default"}
                </Button>
                <Button
                  disabled={busy || over || unchanged || text.trim() === ""}
                  onClick={() => {
                    start();
                    save.mutate(text, settle("Saved"));
                  }}
                >
                  {save.isPending ? "Saving…" : "Save"}
                </Button>
              </>
            }
          >
            <Textarea
              aria-label={label}
              data-proactivity-setting="chief-of-staff-instructions"
              className="min-h-80"
              disabled={busy}
              onChange={(event) => {
                setDraft(event.target.value);
                setSaved(null);
              }}
              value={text}
            />
            <div className="mt-2 flex flex-row items-center justify-between gap-4">
              <p
                className={
                  over
                    ? "text-destructive text-xs"
                    : "text-muted-foreground text-xs"
                }
              >
                {text.trim().length} of {INSTRUCTIONS_LIMIT} characters
              </p>
              {problem ? (
                <span className="text-destructive text-xs" role="alert">
                  {failureSaid(problem)}
                </span>
              ) : saved ? (
                <span className="text-muted-foreground text-xs">{saved}</span>
              ) : null}
            </div>
          </PageCard>
        )}
      </PageSection>
      <PageSection
        count={versions.data?.length}
        description="Every version saved, newest first."
        title={historyTitle}
      >
        {versions.isPending ? (
          <NotReadYet
            className="mt-4"
            loading="Loading the history"
            read={versions}
            said="Couldn't load the history. Try again in a moment."
          />
        ) : versions.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {loadFailure(
              versions.error,
              "Couldn't load the history. Try again in a moment.",
            )}
          </p>
        ) : (
          <PageRows>
            {versions.data.map((version, index) => (
              <Fragment key={version.version}>
                {index > 0 ? <Separator /> : null}
                <VersionRow
                  current={version.version === stored.data?.version}
                  disabled={busy || text === version.text}
                  onUse={() => {
                    setDraft(version.text);
                    setSaved(null);
                    setProblem(null);
                  }}
                  version={version}
                />
              </Fragment>
            ))}
          </PageRows>
        )}
      </PageSection>
    </>
  );
}

/** One saved version: which, how it came about and when, its opening, and Use this. */
function VersionRow({
  version,
  current,
  disabled,
  onUse,
}: {
  version: InstructionVersion;
  current: boolean;
  disabled: boolean;
  onUse: () => void;
}) {
  return (
    <Item data-row="instructions-version" size="sm">
      <ItemContent>
        <ItemTitle>
          Version {version.version}
          <Badge variant={current ? "success" : "muted"}>
            {current ? "Current" : (SOURCE_NAMES[version.source] ?? "Edited")}
          </Badge>
        </ItemTitle>
        <ItemDescription className="line-clamp-1">
          {relativeTime(version.createdAt)} · {version.text.trim()}
        </ItemDescription>
      </ItemContent>
      {current ? null : (
        <ItemActions>
          <Button
            aria-label={`Use version ${version.version}`}
            disabled={disabled}
            onClick={onUse}
            size="sm"
            variant="outline"
          >
            Use this
          </Button>
        </ItemActions>
      )}
    </Item>
  );
}
