import "./bot-settings-panel.fixture";

/**
 * Bot settings in the new design's frame (bot-settings-panel.fixture.tsx) for a Bot with nothing
 * yet, for bot-settings-empty-layout.test.tsx to load in a real browser: no skills (the Bot's or
 * the person's), no memories or
 * memory sources, and
 * on Notifications each state a way can be in: Slack offered and not connected, a phone connected,
 * Microsoft Teams not offered on this OpenBot.
 */

const panelFetch = globalThis.fetch;
const ORG = "/api/v2/organizations/org_acme";

async function answer(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  const method = init?.method ?? "GET";
  if (method === "GET") {
    if (url.pathname === `${ORG}/bots/growth/grants`)
      return Response.json({ grants: [], nextCursor: null });
    if (url.pathname === `${ORG}/skills`)
      return Response.json({ skills: [], nextCursor: null });
    if (url.pathname === `${ORG}/people/me/memories`)
      return Response.json({ memories: [], nextCursor: null });
    if (url.pathname === `${ORG}/people/me/memory-sources`)
      return Response.json({ sources: [], nextCursor: null });
    if (url.pathname === `${ORG}/people/me/destinations`)
      return Response.json({
        destinations: [
          {
            id: "phone-1",
            transport: "sms",
            conversationId: "chat-1",
            botId: "growth",
            address: "+1 (202) 555-0149",
            optedOutAt: null,
            createdAt: "2026-12-01T09:00:00.000Z",
          },
        ],
        nextCursor: null,
      });
    if (url.pathname === `${ORG}/notification-transports`)
      return Response.json({
        notificationTransports: [
          { id: "slack", title: "Slack" },
          { id: "sms", title: "SMS" },
        ],
        nextCursor: null,
      });
  }
  return panelFetch(input, init);
}

globalThis.fetch = Object.assign(answer, { preconnect: panelFetch.preconnect });
