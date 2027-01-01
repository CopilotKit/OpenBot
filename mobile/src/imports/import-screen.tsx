import { router } from "expo-router";
import { Button } from "heroui-native/button";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { AccountHeading } from "../account/account-list";
import { ApiError } from "../api";
import type { AssistantImport, ImportReminder } from "../api/generated/model";
import {
  Notice,
  PrimaryButton,
  ScrollScreen,
  Segmented,
  Text,
  Toggle,
} from "../components";
import { IconBell, IconFileZip, IconMessages } from "../icons";
import { queries } from "../queries";
import { queryClient } from "../query-client";
import { useLoad } from "../use-load";
import { ImportHint, ImportRow, ProgressBar, SourceSteps } from "./parts";
import { pickExport } from "./picked-file";
import {
  importKeys,
  readImportReminder,
  readImports,
  setImportReminder,
} from "./queries";
import {
  PHONE_IMPORT_SOURCES,
  type PhoneImportSource,
  phoneImportSource,
  sourceHint,
} from "./sources";
import { type ExportFile, uploadExport } from "./upload";
import { fileSize, reminderSaid, statusSaid } from "./words";

/**
 * IMPORT ON THE PHONE, in the new design: the design's phone Import screen, doing what the web app's Import screens
 * do through the same API.
 *
 * "Import from" picks the assistant (ChatGPT, Claude or Grok). Under it, the design's line and that assistant's own
 * steps to get its export. Choose file opens the phone's document picker for the zip. Nothing goes up until the
 * person has seen what they picked: the file, where it is from, and that it comes in as theirs only, in the
 * organization they work in. Import sends it a part at a time (./upload.ts); a stopped upload says why, and Try
 * again carries on from the parts that arrived. Once it is in, the import's own screen shows it come in and the real
 * counts. The latest import from that assistant, and the reminder to import again, follow.
 */

/** The refusal of a file that holds more than one person's data: sending it again never changes that. */
const SEVERAL_PEOPLE = "ASSISTANT_IMPORT_SEVERAL_PEOPLE";

/** Where this screen's import has got. */
export type ImportStage =
  | { kind: "choose" }
  | { kind: "review"; file: ExportFile }
  | { kind: "sending"; file: ExportFile; done: number; total: number }
  | { kind: "failed"; file: ExportFile; message: string; again: boolean };

/** What a failure to send says: the server's sentence, or the web app's words for one with none. */
function failureSaid(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return "Couldn't upload your file. Try again.";
}

export function ImportScreen() {
  const [sourceId, setSourceId] = useState<PhoneImportSource["id"]>("chatgpt");
  const source = phoneImportSource(sourceId);
  const [stage, setStage] = useState<ImportStage>({ kind: "choose" });
  const [pickError, setPickError] = useState("");
  const imports = useLoad({
    queryKey: importKeys.list(),
    queryFn: readImports,
  });
  const reminder = useLoad({
    queryKey: importKeys.reminder(),
    queryFn: readImportReminder,
  });
  const organizations = useLoad(queries.organizations());
  const organization = organizations.data?.organizations.find(
    (one) => one.id === organizations.data?.currentId,
  )?.name;
  // Held from the press until its upload ends, so a second press in the same moment does nothing.
  const busy = useRef(false);
  // Left before the upload ended: it carries on and starts the import, and nothing is drawn or opened for it here.
  const shown = useRef(true);
  useEffect(
    () => () => {
      shown.current = false;
    },
    [],
  );

  async function choose() {
    setPickError("");
    try {
      const file = await pickExport();
      if (file) setStage({ kind: "review", file });
    } catch (failure) {
      setPickError(
        failure instanceof Error
          ? failure.message
          : "Couldn't open your files. Try again.",
      );
    }
  }

  async function send(file: ExportFile) {
    if (busy.current) return;
    busy.current = true;
    setStage({ kind: "sending", file, done: 0, total: file.size });
    try {
      const started = await uploadExport({
        file,
        source: source.id,
        earlier: imports.data ?? [],
        onProgress: (done, total) => {
          if (shown.current) setStage({ kind: "sending", file, done, total });
        },
      });
      void queryClient.invalidateQueries({ queryKey: importKeys.all });
      if (!shown.current) return;
      setStage({ kind: "choose" });
      router.push({ pathname: "/import-result", params: { id: started.id } });
    } catch (error) {
      // The list is read again, so pressing Try again finds the import this file started and carries it on.
      await imports.refresh();
      if (shown.current)
        setStage({
          kind: "failed",
          file,
          message: failureSaid(error),
          again: !(error instanceof ApiError && error.code === SEVERAL_PEOPLE),
        });
    } finally {
      busy.current = false;
    }
  }

  const latest = imports.data?.find((one) => one.source === source.id);
  return (
    <ScrollScreen className="gap-0 px-0 pt-2">
      <ImportPanel
        source={source}
        stage={stage}
        organization={organization}
        pickError={pickError}
        onSource={(id) => {
          if (stage.kind === "sending") return;
          setSourceId(id);
          setStage({ kind: "choose" });
        }}
        onChoose={() => void choose()}
        onImport={(file) => void send(file)}
        onCancel={() => setStage({ kind: "choose" })}
      />
      {latest ? (
        <LatestImport
          one={latest}
          onOpen={() =>
            router.push({
              pathname: "/import-result",
              params: { id: latest.id },
            })
          }
        />
      ) : null}
      <ReminderSection
        reminder={reminder.data}
        error={reminder.error}
        onChange={setImportReminder}
      />
    </ScrollScreen>
  );
}

/**
 * The top of the Import screen, drawn from what it is given: the assistant picked, the design's line and its steps,
 * and the file's row in whichever stage it is.
 */
export function ImportPanel({
  source,
  stage,
  organization,
  pickError,
  onSource,
  onChoose,
  onImport,
  onCancel,
}: {
  source: PhoneImportSource;
  stage: ImportStage;
  /** The organization the person works in, where what comes in lands. */
  organization?: string;
  pickError?: string;
  onSource: (id: PhoneImportSource["id"]) => void;
  onChoose: () => void;
  onImport: (file: ExportFile) => void;
  onCancel: () => void;
}) {
  return (
    <View>
      <AccountHeading title="Import from" />
      <View className="px-[21px]">
        <Segmented
          label="Import from"
          options={PHONE_IMPORT_SOURCES.map((one) => ({
            value: one.id,
            label: one.name,
          }))}
          value={source.id}
          onChange={onSource}
        />
      </View>
      <ImportHint text={sourceHint(source)} />
      <SourceSteps source={source} />
      <View className="pt-[22px]">
        <FileStage
          source={source}
          stage={stage}
          organization={organization}
          onChoose={onChoose}
          onImport={onImport}
          onCancel={onCancel}
        />
      </View>
      {pickError ? (
        <View className="px-[21px] pt-3">
          <Notice message={pickError} />
        </View>
      ) : null}
    </View>
  );
}

/** Where the scope line says what comes in lands. */
function scopeSaid(organization: string | undefined): string {
  return organization
    ? `Everything in it comes in as yours, in ${organization}. Only you can see it.`
    : "Everything in it comes in as yours. Only you can see it.";
}

function FileStage({
  source,
  stage,
  organization,
  onChoose,
  onImport,
  onCancel,
}: {
  source: PhoneImportSource;
  stage: ImportStage;
  organization?: string;
  onChoose: () => void;
  onImport: (file: ExportFile) => void;
  onCancel: () => void;
}) {
  if (stage.kind === "choose")
    return (
      <ImportRow
        icon={IconFileZip}
        title="Choose file"
        value={`The zip file from ${source.name}`}
        onPress={onChoose}
      />
    );
  const file = stage.file;
  const fileLine = `${fileSize(file.size)} · From ${source.name} · Only you`;
  if (stage.kind === "sending") {
    const percent =
      stage.total > 0 ? Math.floor((stage.done / stage.total) * 100) : 0;
    return (
      <View>
        <AccountHeading title="Uploading" />
        <ImportRow
          icon={IconFileZip}
          title={file.name}
          value={`Uploading ${fileSize(stage.done)} of ${fileSize(stage.total)}`}
          trailing={
            <Text tone="muted" className="text-[13px] tabular-nums">
              {`${percent}%`}
            </Text>
          }
        />
        <View className="px-[21px] pt-1">
          <ProgressBar percent={percent} label={`Uploading ${file.name}`} />
        </View>
        <ImportHint text="Keep OpenBot open until it's done. The import carries on by itself after that." />
      </View>
    );
  }
  return (
    <View>
      <AccountHeading title="Ready to import" />
      <ImportRow icon={IconFileZip} title={file.name} value={fileLine} />
      <ImportHint text={scopeSaid(organization)} />
      {stage.kind === "failed" ? (
        <View className="px-[21px] pt-3">
          <Notice message={stage.message} />
        </View>
      ) : null}
      <View className="gap-2 px-[21px] pt-4">
        {stage.kind === "failed" && !stage.again ? null : (
          <PrimaryButton onPress={() => onImport(file)}>
            {stage.kind === "failed" ? "Try again" : "Import"}
          </PrimaryButton>
        )}
        <Button variant="ghost" onPress={onCancel}>
          <Button.Label>Choose another file</Button.Label>
        </Button>
      </View>
    </View>
  );
}

/** The newest import from the assistant picked: what it brought, or where it stands, opening its own screen. */
export function LatestImport({
  one,
  onOpen,
}: {
  one: AssistantImport;
  onOpen: () => void;
}) {
  return (
    <View>
      <AccountHeading title="Latest import" />
      <ImportRow
        icon={IconMessages}
        title={statusSaid(one)}
        {...(one.fileName ? { value: one.fileName } : {})}
        onPress={onOpen}
      />
    </View>
  );
}

/** The reminder to import again: on or off, as the web app's Reminder switch sets it. */
export function ReminderSection({
  reminder,
  error,
  onChange,
}: {
  reminder: ImportReminder | undefined;
  error?: string;
  onChange: (enabled: boolean) => Promise<void>;
}) {
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState("");
  if (!reminder && !error) return null;
  return (
    <View>
      <AccountHeading title="Reminder" />
      <ImportRow
        icon={IconBell}
        title="Remind me to import again"
        value={
          reminder
            ? reminderSaid(reminder)
            : "Couldn't load your reminder. Try again in a moment."
        }
        trailing={
          <Toggle
            label="Remind me to import again"
            value={reminder?.enabled ?? false}
            disabled={!reminder || saving}
            onValueChange={(enabled) => {
              setFailed("");
              setSaving(true);
              onChange(enabled)
                .catch((failure: unknown) =>
                  setFailed(
                    failure instanceof Error
                      ? failure.message
                      : "Couldn't change your reminder. Try again.",
                  ),
                )
                .finally(() => setSaving(false));
            }}
          />
        }
      />
      {failed ? (
        <View className="px-[21px] pt-2">
          <Notice message={failed} />
        </View>
      ) : null}
    </View>
  );
}
