import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { IconCloudUpload, IconFile } from "@/components/icons";
import type { ImportSourceEntry } from "@/components/imports/sources";
import { Button } from "@/components/ui/button";
import {
  Progress,
  ProgressLabel,
  ProgressValue,
} from "@/components/ui/progress";
import type { AssistantImport } from "@/lib/api/generated/model";
import { fileSize } from "@/lib/bug-reports/attachments";
import { uploadExportMutationOptions } from "@/lib/imports/mutations";
import { packFiles } from "@/lib/imports/pack";
import { importListQueryOptions } from "@/lib/imports/queries";
import { ClientError } from "@/lib/client";
import { importKeyOf } from "@/lib/imports/upload";
import { type Failure, failureOf, failureSaid } from "@/lib/load-failure";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * Refusals of the file itself, which sending the same files again can never change: a whole
 * organization's export (ASSISTANT_IMPORT_SEVERAL_PEOPLE) is refused every time it is started. Its
 * sentence says where to go instead, and Try again isn't offered.
 */
const REFUSED_FOR_GOOD = new Set(["ASSISTANT_IMPORT_SEVERAL_PEOPLE"]);

function refusedForGood(failure: Failure): boolean {
  return (
    failure instanceof ClientError &&
    failure.code !== undefined &&
    REFUSED_FOR_GOOD.has(failure.code)
  );
}

/**
 * Where the upload has got: getting several files ready as one (`preparing`), then sending it.
 * `label` names what goes: the file, or how many files.
 */
type Sending = {
  label: string;
  preparing: boolean;
  done: number;
  total: number;
};

/**
 * Where a person adds their export: dropped on the box or picked with Choose file.
 *
 * The file goes up a part at a time (`uploadExport`), with its progress drawn as it goes. Files
 * added together are one import (a large Claude export is several zips, a big Grok Bot several
 * JSON files, and each part names things in the others): they are packed into one zip first
 * (`packFiles`) and that goes up like any export. Once it is in and started, the server brings it
 * in by itself and the screen moves on to it; until then leaving would stop the upload, so the
 * screen says so and the page asks before it closes. A failure says why, and Try again sends the
 * same files again: an upload that stopped carries on from the parts that arrived.
 */
export function ExportDrop({
  source,
  onSendingChange,
}: {
  source: ImportSourceEntry;
  /** Told when an upload starts and ends, so the screen can hold its Back link meanwhile. */
  onSendingChange?: (sending: boolean) => void;
}) {
  const id = useId();
  const picker = useRef<HTMLInputElement>(null);
  const navigate = useNavigate();
  const earlier = useQuery(importListQueryOptions());
  const upload = useMutation(uploadExportMutationOptions(queryClient));
  const [sending, setSending] = useState<Sending | null>(null);
  const [failed, setFailed] = useState<{
    files: File[];
    failure: Failure;
  } | null>(null);
  const [over, setOver] = useState(false);

  useEffect(() => {
    onSendingChange?.(sending !== null);
    if (!sending) return;
    // Closing the tab mid-upload stops it: the browser asks first, as every uploader's page does.
    const ask = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", ask);
    return () => window.removeEventListener("beforeunload", ask);
  }, [sending, onSendingChange]);

  /*
   * Held from the first drop or pick until its upload ends, read where the press lands: a second
   * press in the same moment, before the screen has redrawn as uploading, finds it set and does
   * nothing.
   */
  const busy = useRef(false);

  const send = async (files: File[]) => {
    if (files.length === 0 || busy.current) return;
    busy.current = true;
    try {
      await sendFiles(files);
    } finally {
      busy.current = false;
    }
  };

  const sendFiles = async (files: File[]) => {
    setFailed(null);
    const label =
      files.length === 1 ? (files[0]?.name ?? "") : `${files.length} files`;
    let started: AssistantImport;
    try {
      // Files added together are one import: packed into one zip, read by the importer as one.
      const file = await packFiles(files, {
        onProgress: (done, total) =>
          setSending({ label, preparing: true, done, total }),
      });
      setSending({ label, preparing: false, done: 0, total: file.size });
      started = await upload.mutateAsync({
        file,
        source: source.id,
        // The files as picked, not the zip they were packed into, which is new every time.
        key: importKeyOf(files, source.id),
        earlier: earlier.data ?? [],
        onProgress: (done, total) =>
          setSending({ label, preparing: false, done, total }),
      });
    } catch (thrown) {
      setSending(null);
      setFailed({
        files,
        failure: failureOf(
          thrown,
          files.length > 1
            ? "Couldn't upload your files. Try again."
            : "Couldn't upload your file. Try again.",
        ),
      });
      return;
    }
    setSending(null);
    await navigate({
      to: "/settings/imports/$importId",
      params: { importId: started.id },
    });
  };

  if (sending) {
    const percent =
      sending.total > 0 ? Math.floor((sending.done / sending.total) * 100) : 0;
    return (
      <div
        className="mt-2 flex flex-col gap-3 rounded-lg border border-border p-4"
        data-slot="export-upload"
      >
        <Progress value={percent}>
          <ProgressLabel className="flex min-w-0 items-center gap-2">
            <IconFile className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate">{sending.label}</span>
          </ProgressLabel>
          <ProgressValue />
        </Progress>
        <p className="text-muted-foreground text-sm text-pretty">
          {sending.preparing
            ? "Getting your files ready to upload together. "
            : `Uploading ${fileSize(sending.done)} of ${fileSize(sending.total)}. `}
          Keep this page open until it's done. The import carries on by itself
          after that.
        </p>
      </div>
    );
  }

  return (
    <div className="mt-2 flex flex-col gap-3">
      <label
        className={cn(
          "flex cursor-pointer flex-col items-center gap-3 rounded-lg border border-dashed border-border px-4 py-8 text-center transition-colors hover:bg-muted/40",
          over && "border-primary bg-muted/60",
        )}
        data-slot="export-drop"
        htmlFor={`${id}-file`}
        onDragLeave={() => setOver(false)}
        onDragOver={(event) => {
          event.preventDefault();
          setOver(true);
        }}
        onDrop={(event) => {
          event.preventDefault();
          setOver(false);
          const dropped = [...event.dataTransfer.files];
          void send(source.file?.multiple ? dropped : dropped.slice(0, 1));
        }}
      >
        <span className="flex size-10 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <IconCloudUpload className="size-5" />
        </span>
        <span className="flex flex-col gap-1">
          <span className="font-medium text-sm">
            {source.file?.multiple
              ? "Drop your zip files here"
              : "Drop your zip file here"}
          </span>
          <span className="text-muted-foreground text-sm">
            {source.file?.multiple
              ? "Add them as they came. There's no need to unzip them."
              : "Add it as it came. There's no need to unzip it."}
          </span>
        </span>
        <Button
          onClick={() => picker.current?.click()}
          size="sm"
          type="button"
          variant="outline"
        >
          {source.file?.multiple ? "Choose files" : "Choose file"}
        </Button>
      </label>
      <input
        accept={source.file?.accept}
        className="sr-only"
        id={`${id}-file`}
        multiple={source.file?.multiple ?? false}
        onChange={(event) => {
          const picked = [...(event.target.files ?? [])];
          // The same file can be picked again, to carry on after a failure.
          event.target.value = "";
          void send(picked);
        }}
        ref={picker}
        tabIndex={-1}
        type="file"
      />
      {failed ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(failed.failure)}
          </p>
          {refusedForGood(failed.failure) ? null : (
            <Button
              onClick={() => void send(failed.files)}
              size="sm"
              type="button"
              variant="outline"
            >
              Try again
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}
