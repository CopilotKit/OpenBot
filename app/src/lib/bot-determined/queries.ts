import { queryOptions } from "@tanstack/react-query";
import {
  getBotDetermined,
  getDownloadBotSkillFileUrl,
} from "@/lib/api/generated/bot-instructions-and-skills/bot-instructions-and-skills";
import type {
  BotDetermined,
  BotDeterminedFile,
  BotDeterminedSkill,
  BotInstructionsFile,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { whileBotAdmin } from "@/lib/bot-admin/when-off";
import { client } from "@/lib/client";

/**
 * A Bot's determined/ folder (Bot Admin): its INSTRUCTIONS.md and each skill it offers, file by file,
 * as getBotDetermined answers. The browser's types are the spec's own.
 */
export type BotDeterminedFolder = BotDetermined;
export type BotDeterminedSkillFolder = BotDeterminedSkill;
export type BotSkillFile = BotDeterminedFile;
export type BotInstructions = BotInstructionsFile;

/**
 * The keys of a Bot's determined/ folder. `all(botId)` is the invalidation root for one Bot: slice 9's
 * Move to determined/ invalidates it, so the moved skill shows up here.
 */
export const botDeterminedKeys = {
  all: (botId: string) => ["bot-determined", botId] as const,
  folder: (botId: string) => ["bot-determined", botId, "folder"] as const,
  file: (botId: string, slug: string, path: string) =>
    ["bot-determined", botId, "file", slug, path] as const,
};

export function botDeterminedQueryOptions(botId: string) {
  return queryOptions({
    queryKey: botDeterminedKeys.folder(botId),
    queryFn: async ({ signal }): Promise<BotDeterminedFolder> =>
      whileBotAdmin(() =>
        getBotDetermined(organizationId(), botId, {
          signal,
          fallback: "Couldn't load this Bot's instructions and skills.",
        }),
      ),
  });
}

/** One file of a skill as the viewer draws it: its text, or its bytes for a PDF, picture or other. */
export type BotSkillFileContent =
  | { kind: "text"; text: string }
  | { kind: "bytes"; bytes: ArrayBuffer; mediaType: string };

/**
 * One file of a Bot's skill (downloadBotSkillFile), read as text when the folder's listing says it is
 * text, otherwise as bytes. Its address is the generated client's; the bytes come back as a plain
 * response, which the generated function, made for JSON, can't read.
 */
export function botSkillFileQueryOptions(
  botId: string,
  slug: string,
  file: Pick<BotSkillFile, "path" | "text" | "mediaType">,
) {
  return queryOptions({
    queryKey: botDeterminedKeys.file(botId, slug, file.path),
    queryFn: async ({ signal }): Promise<BotSkillFileContent> => {
      const response = await whileBotAdmin(() =>
        client(
          getDownloadBotSkillFileUrl(organizationId(), botId, slug, {
            path: file.path,
          }),
          { signal, fallback: "Couldn't load this file." },
        ),
      );
      return file.text
        ? { kind: "text", text: await response.text() }
        : {
            kind: "bytes",
            bytes: await response.arrayBuffer(),
            mediaType: file.mediaType,
          };
    },
    // A reference file can be tens of megabytes: let it go a minute after nothing shows it.
    gcTime: 60_000,
  });
}
