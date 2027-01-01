import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { AccountHeading } from "../account/account-list";
import { ApiError, ORGANIZATION_ID } from "../api";
import { startAssistantImport } from "../api/generated/imports/imports";
import type { AssistantImport, ImportSummary } from "../api/generated/model";
import { Notice, PrimaryButton, ScrollScreen, Text } from "../components";
import {
  IconAlertTriangle,
  IconApps,
  IconBook,
  IconBrain,
  IconCalendarRepeat,
  IconInfoCircle,
  IconMessages,
  IconNotes,
  IconRobot,
  type TablerIcon,
} from "../icons";
import { queryClient } from "../query-client";
import { formatDate } from "../shared-copy/tool-name";
import { ImportHint, ImportRow, ProgressBar } from "./parts";
import {
  importFinished,
  importKeys,
  pollWhileRunning,
  readImport,
} from "./queries";
import {
  countSaid,
  fileSize,
  importTitle,
  isRunning,
  KIND_TITLES,
  progressPercent,
  progressSaid,
  receivedPercent,
  type SummaryKind,
  summaryKinds,
} from "./words";

/**
 * ONE IMPORT ON THE PHONE: how far it has got while the server brings it in, and once done, the real counts of what
 * came in, as the web app's import screen shows them (app/src/routes/_authed/settings/imports.$importId.tsx). Asked
 * again every couple of seconds while it runs, and the moment it finishes, what it brought is read again everywhere.
 */
export function ImportResultScreen({ importId }: { importId: string }) {
  const query = useQuery({
    queryKey: importKeys.detail(importId),
    queryFn: () => readImport(importId),
    refetchInterval: (state) => pollWhileRunning(state.state.data),
  });
  const one = query.data;
  const wasRunning = useRef(false);
  useEffect(() => {
    if (!one) return;
    if (isRunning(one)) wasRunning.current = true;
    else if (wasRunning.current) {
      wasRunning.current = false;
      void importFinished();
    }
  }, [one]);
  return (
    <ScrollScreen className="gap-0 px-0 pt-2">
      {one ? (
        <ImportResult one={one} />
      ) : query.error ? (
        <View className="px-[21px] pt-4">
          <Notice
            message={
              query.error instanceof Error
                ? query.error.message
                : "Couldn't load this import. Try again in a moment."
            }
          />
        </View>
      ) : null}
    </ScrollScreen>
  );
}

/** "Dec 8", or "Dec 8, 2025" for another year. */
function dayOf(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return formatDate(date, {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/** An import, drawn from what the server says of it. */
export function ImportResult({ one }: { one: AssistantImport }) {
  const said = one.fileName
    ? `You added ${one.fileName} (${fileSize(one.sizeBytes)}) on ${dayOf(one.createdAt)}.`
    : `You added this file on ${dayOf(one.createdAt)}.`;
  return (
    <View>
      <View className="gap-1 px-[21px] pt-2">
        <Text
          accessibilityRole="header"
          className="font-semibold text-[22px] leading-[28px] tracking-[-0.4px]"
        >
          {importTitle(one)}
        </Text>
        <Text tone="muted" className="text-[15px] leading-[21px]">
          {said}
        </Text>
      </View>
      {one.status === "imported" && one.summary ? (
        <Summary summary={one.summary} />
      ) : one.status === "failed" ? (
        <Stopped one={one} />
      ) : one.status === "waiting-for-file" || one.status === "receiving" ? (
        <UploadStopped one={one} />
      ) : (
        <Running one={one} />
      )}
    </View>
  );
}

function Running({ one }: { one: AssistantImport }) {
  const percent = progressPercent(one);
  const label = one.status === "ready" ? "Starting" : progressSaid(one);
  return (
    <View>
      <AccountHeading title="Importing" />
      <View className="gap-2 px-[21px]">
        <View className="flex-row items-center justify-between">
          <Text className="text-[15px] leading-[22px]">{label}</Text>
          {percent === null ? null : (
            <Text tone="muted" className="text-[13px] tabular-nums">
              {`${percent}%`}
            </Text>
          )}
        </View>
        <ProgressBar percent={percent} label={label} />
      </View>
      <ImportHint text="You can leave this screen. The import carries on by itself, and your conversations appear as they come in." />
    </View>
  );
}

function UploadStopped({ one }: { one: AssistantImport }) {
  return (
    <View>
      <AccountHeading title="Upload stopped" />
      <ImportHint
        text={`The upload stopped at ${receivedPercent(one)}%. Add the same file again to carry on from there.`}
      />
      <View className="px-[21px] pt-4">
        <PrimaryButton onPress={() => router.back()}>
          Add the file again
        </PrimaryButton>
      </View>
    </View>
  );
}

/** An import that stopped: why, and Try again, which goes on from where it got to. */
function Stopped({ one }: { one: AssistantImport }) {
  const [starting, setStarting] = useState(false);
  const [failed, setFailed] = useState("");
  return (
    <View>
      <AccountHeading title="It stopped" />
      <ImportRow
        icon={IconAlertTriangle}
        title={one.error ?? "The import stopped."}
        titleLines={0}
      />
      <ImportHint text="Try again to carry on from where it stopped. Nothing it brought in so far is made twice." />
      {failed ? (
        <View className="px-[21px] pt-3">
          <Notice message={failed} />
        </View>
      ) : null}
      <View className="px-[21px] pt-4">
        <PrimaryButton
          disabled={starting}
          onPress={() => {
            setStarting(true);
            setFailed("");
            startAssistantImport(ORGANIZATION_ID, one.id, {
              // Pressed again on this same stop, it is the same start.
              headers: {
                "Idempotency-Key":
                  `retry-${one.id}-${one.finishedAt ?? ""}`.slice(0, 128),
              },
            })
              .then((now) =>
                queryClient.setQueryData(importKeys.detail(one.id), now),
              )
              .catch((error: unknown) =>
                setFailed(
                  error instanceof ApiError
                    ? error.message
                    : "Couldn't start it again. Try again.",
                ),
              )
              .finally(() => setStarting(false));
          }}
        >
          {starting ? "Starting…" : "Try again"}
        </PrimaryButton>
      </View>
    </View>
  );
}

const KIND_ICONS: Record<SummaryKind, TablerIcon> = {
  conversations: IconMessages,
  bots: IconRobot,
  routines: IconCalendarRepeat,
  skills: IconBook,
  memories: IconBrain,
  apps: IconApps,
};

const INSTRUCTIONS_SAID: Record<string, string> = {
  added: "Added to your standing instructions.",
  unchanged: "Already in your standing instructions.",
};

/** The note saying keys and tokens in the apps' settings stayed behind. */
const KEYS_KEPT = "secret-dropped";

/** What a finished import brought: the server's counts for each kind it had any of, and its notes. */
function Summary({ summary }: { summary: ImportSummary }) {
  const instructions = INSTRUCTIONS_SAID[summary.instructions];
  const keysKept = summary.notes.filter((note) => note.code === KEYS_KEPT);
  const notes = summary.notes.filter((note) => note.code !== KEYS_KEPT);
  return (
    <View>
      <AccountHeading title="What came in" />
      {summaryKinds(summary).map((kind) => (
        <ImportRow
          key={kind.key}
          icon={KIND_ICONS[kind.key]}
          title={KIND_TITLES[kind.key]}
          value={`${countSaid(summary[kind.key])}${
            kind.key === "routines" && summary.routines.added > 0
              ? ". New routines are off until you turn them on."
              : ""
          }`}
        />
      ))}
      {instructions ? (
        <ImportRow
          icon={IconNotes}
          title="Custom instructions"
          value={instructions}
        />
      ) : null}
      {summary.reconnect.length > 0 ? (
        <>
          <AccountHeading title="Connectors to reconnect" />
          <ImportRow
            icon={IconApps}
            title={
              summary.reconnect.length === 1
                ? "1 connector to reconnect"
                : `${summary.reconnect.length} connectors to reconnect`
            }
            value="Sign-ins never come over from another assistant. Connect your accounts again in OpenBot."
            onPress={() => router.push("/connections")}
          />
          {keysKept.length > 0 ? (
            <ImportHint text={keysKept.map((note) => note.message).join(" ")} />
          ) : null}
        </>
      ) : null}
      {notes.length > 0 ? (
        <>
          <AccountHeading title="Notes" />
          {notes.map((note) => (
            <ImportRow
              key={`${note.code}:${note.message}`}
              icon={IconInfoCircle}
              title={note.message}
              titleLines={0}
            />
          ))}
        </>
      ) : null}
    </View>
  );
}
