import "./bot-settings-panel.fixture";
import {
  getGetBotRunTraceResponseMock,
  getListBotAuditLogResponseMock,
} from "@/lib/api/generated/bot-admin-audit/bot-admin-audit.msw";
import { getGetBotUsageResponseMock } from "@/lib/api/generated/bot-admin-usage/bot-admin-usage.msw";

/**
 * Bot settings in the new design's frame (bot-settings-panel.fixture.tsx), with the Bot's audit
 * log, its usage and a run's trace answered as the spec's own examples, for
 * bot-settings-usage-layout.test.tsx to load in a real browser. The reader is an organization admin,
 * so Activity draws Changes and Usage.
 */

const panelFetch = globalThis.fetch;

async function answer(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  const bot = url.pathname.match(
    /^\/api\/v2\/organizations\/[^/]+\/bots\/growth\/(.+)$/,
  )?.[1];
  if (bot === "audit-log") {
    const page = getListBotAuditLogResponseMock();
    const kind = url.searchParams.get("kind");
    return Response.json({
      ...page,
      entries: page.entries.filter(
        (entry) =>
          kind === "all" ||
          (kind === "changes"
            ? entry.kind === "change"
            : entry.kind !== "change"),
      ),
    });
  }
  if (bot === "usage")
    return Response.json({
      ...getGetBotUsageResponseMock(),
      botId: "growth",
      days: Number(url.searchParams.get("days") ?? 30),
    });
  if (bot?.startsWith("runs/") && bot.endsWith("/timeline"))
    return Response.json(getGetBotRunTraceResponseMock());
  return panelFetch(input, init);
}

globalThis.fetch = Object.assign(answer, { preconnect: panelFetch.preconnect });
