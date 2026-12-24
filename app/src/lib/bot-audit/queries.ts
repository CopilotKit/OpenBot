import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import {
  exportBotCompliance,
  exportBotRunTrace,
  getBotRunTrace,
  listBotAuditLog,
} from "@/lib/api/generated/bot-admin-audit/bot-admin-audit";
import type {
  BotAuditKindParameter,
  BotAuditLogPage,
  BotRunTrace,
  BotTraceExportFormatParameter,
} from "@/lib/api/generated/model";
import { organizationId } from "@/lib/api/request";
import { saveFile } from "@/lib/downloads";

/**
 * Bot Admin's audit log and traces: a Bot's conversation events and the changes made to it
 * (`listBotAuditLog`), one run step by step (`getBotRunTrace`), a run's trace as a file
 * (`exportBotRunTrace`) and the Bot's compliance file (`exportBotCompliance`).
 *
 * NEVER WHAT ANYBODY WROTE. An entry names who, when and whose conversation; a trace says "hidden"
 * where there was content, as Claude's and ChatGPT's audit logs and Copilot Studio's activity keep
 * to metadata. The compliance file is the one place a person's learned items reach an admin, and the
 * server puts every download on the audit trail.
 *
 * Only for the organization's admins, and only where Bot Admin is on: anybody else is refused
 * (403 `PERMISSION_DENIED`, or `BOT_ADMIN_OFF` where Bot Admin isn't offered).
 */
export type BotAuditKind = BotAuditKindParameter;
export type BotTraceFormat = BotTraceExportFormatParameter;
export type BotAuditPage = BotAuditLogPage;
export type BotRunTraceRecord = BotRunTrace;

/** The entries shown before "Show all", as the prototype shows them. */
export const AUDIT_FIRST = 5;
/** A page after "Show all". */
const AUDIT_PAGE = 50;

export const botAuditKeys = {
  all: ["bot-audit"] as const,
  log: (botId: string, kind: BotAuditKind) =>
    ["bot-audit", "log", botId, { kind }] as const,
  trace: (botId: string, runId: string) =>
    ["bot-audit", "trace", botId, runId] as const,
};

/*
 * A log changes with every conversation and every change, but an admin reading it doesn't need it
 * by the second: a minute-old answer is read again when they come back to it, and nothing polls.
 */
const AUDIT_STALE_MS = 60_000;

/**
 * A Bot's audit log, newest first: the first five, then a page at a time once the person asks for
 * them all (`fetchNextPage`).
 */
export function botAuditLogQueryOptions(botId: string, kind: BotAuditKind) {
  return infiniteQueryOptions({
    queryKey: botAuditKeys.log(botId, kind),
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }): Promise<BotAuditPage> =>
      listBotAuditLog(
        organizationId(),
        botId,
        {
          kind,
          limit: pageParam ? AUDIT_PAGE : AUDIT_FIRST,
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        { signal, fallback: "Couldn't load this Bot's audit log." },
      ),
    getNextPageParam: (last) => last.nextCursor,
    staleTime: AUDIT_STALE_MS,
  });
}

/** One run, step by step. A run's steps don't change once it has ended, so it is read once. */
export function botRunTraceQueryOptions(botId: string, runId: string) {
  return queryOptions({
    queryKey: botAuditKeys.trace(botId, runId),
    queryFn: ({ signal }): Promise<BotRunTraceRecord> =>
      getBotRunTrace(organizationId(), botId, runId, {
        signal,
        fallback: "Couldn't load this run's trace.",
      }),
    staleTime: AUDIT_STALE_MS,
  });
}

/** The name the server gives a download (`Content-Disposition`), or ours when it gives none. */
function fileName(header: string | null, fallback: string): string {
  const named = header ? /filename="?([^";]+)"?/.exec(header)?.[1] : undefined;
  return named?.trim() || fallback;
}

/** Hands the person a run's trace as a file, in the format they chose. */
export async function downloadBotRunTrace(
  botId: string,
  runId: string,
  format: BotTraceFormat,
): Promise<void> {
  let disposition: string | null = null;
  const body = await exportBotRunTrace(
    organizationId(),
    botId,
    runId,
    { format },
    {
      fallback: "Couldn't export this trace. Try again.",
      onResponse: (response) => {
        disposition = response.headers.get("content-disposition");
      },
    },
  );
  const text =
    typeof body === "string" ? body : `${JSON.stringify(body, null, 2)}\n`;
  const transcript = format === "transcript";
  saveFile({
    name: fileName(
      disposition,
      `trace-${runId}.${transcript ? "txt" : format === "opentelemetry" ? "otlp.json" : "json"}`,
    ),
    blob: new Blob([text], {
      type: transcript ? "text/plain;charset=utf-8" : "application/json",
    }),
  });
}

/** Hands the person the Bot's compliance file. */
export async function downloadBotCompliance(botId: string): Promise<void> {
  let disposition: string | null = null;
  const file = await exportBotCompliance(organizationId(), botId, {
    fallback: "Couldn't export the compliance file. Try again.",
    onResponse: (response) => {
      disposition = response.headers.get("content-disposition");
    },
  });
  saveFile({
    name: fileName(disposition, `compliance-${botId}.json`),
    blob: new Blob([`${JSON.stringify(file, null, 2)}\n`], {
      type: "application/json",
    }),
  });
}
