import { useState } from "react";
import { View } from "react-native";
import type { AssistantImport, ImportReminder } from "../api/generated/model";
import { Text } from "../components";
import { ImportResult } from "./import-result";
import {
  ImportPanel,
  type ImportStage,
  LatestImport,
  ReminderSection,
} from "./import-screen";
import { phoneImportSource } from "./sources";
import type { ExportFile } from "./upload";

const FILE: ExportFile = {
  name: "chatgpt-export-2026-12-30.zip",
  size: 84 * 1024 * 1024,
  read: async () => new Uint8Array(),
};

const BASE: AssistantImport = {
  id: "imp_gallery",
  status: "imported",
  source: "chatgpt",
  sourceName: "ChatGPT",
  fileName: FILE.name,
  sizeBytes: FILE.size,
  partBytes: 32 * 1024 * 1024,
  partCount: 3,
  maxFileBytes: 10 * 1024 * 1024 * 1024,
  receivedParts: [1, 2, 3],
  createdAt: "2026-12-31T15:00:00.000Z",
};

const count = (added: number, updated = 0, unchanged = 0) => ({
  added,
  updated,
  unchanged,
  skipped: 0,
});

const IMPORTED: AssistantImport = {
  ...BASE,
  summary: {
    conversations: count(412, 3, 40),
    bots: count(2),
    routines: count(0),
    skills: count(0),
    memories: count(18),
    apps: count(0),
    instructions: "added",
    reconnect: [],
    notes: [
      {
        code: "branch-left-out",
        message:
          "3 conversations had edited messages. Only the version you kept came over.",
      },
    ],
  },
};

const RUNNING: AssistantImport = {
  ...BASE,
  status: "importing",
  progress: {
    stage: "conversations",
    conversations: 120,
    conversationsTotal: 412,
  },
};

const STOPPED: AssistantImport = {
  ...BASE,
  status: "failed",
  error: "The import stopped partway through. Nothing was lost.",
};

const REMINDER: ImportReminder = { enabled: true, everyDays: 30, due: [] };

/**
 * Import's parts in the dev gallery (app/gallery.tsx), in the states the design draws: Import from with each
 * assistant's steps, the file chosen and shown before import, uploading, an upload that stopped, the latest import,
 * the reminder on and off, and an import running, done with its counts, and stopped. Sample content only, never the
 * person's.
 */
export function ImportGallery() {
  const [sourceId, setSourceId] = useState("chatgpt");
  const [stage, setStage] = useState<ImportStage>({ kind: "choose" });
  const [reminder, setReminder] = useState(REMINDER);
  const source = phoneImportSource(sourceId);
  const stages: { title: string; stage: ImportStage }[] = [
    { title: "File chosen", stage: { kind: "review", file: FILE } },
    {
      title: "Uploading",
      stage: {
        kind: "sending",
        file: FILE,
        done: 36 * 1024 * 1024,
        total: FILE.size,
      },
    },
    {
      title: "Upload stopped",
      stage: {
        kind: "failed",
        file: FILE,
        message: "Couldn't upload your file. Try again.",
        again: true,
      },
    },
  ];
  const none = () => {};
  return (
    <View className="-mx-4 gap-6">
      <ImportPanel
        source={source}
        stage={stage}
        organization="Northstar"
        onSource={setSourceId}
        onChoose={() => setStage({ kind: "review", file: FILE })}
        onImport={none}
        onCancel={() => setStage({ kind: "choose" })}
      />
      <LatestImport one={IMPORTED} onOpen={none} />
      <ReminderSection
        reminder={reminder}
        onChange={async (enabled) => setReminder({ ...reminder, enabled })}
      />
      {stages.map((each) => (
        <View key={each.title} className="gap-1">
          <Text variant="caption" tone="muted" className="px-[21px]">
            {each.title}
          </Text>
          <ImportPanel
            source={phoneImportSource("claude")}
            stage={each.stage}
            organization="Northstar"
            onSource={none}
            onChoose={none}
            onImport={none}
            onCancel={none}
          />
        </View>
      ))}
      <ImportResult one={RUNNING} />
      <ImportResult one={IMPORTED} />
      <ImportResult one={STOPPED} />
    </View>
  );
}
