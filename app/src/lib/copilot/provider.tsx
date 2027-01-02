import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import {
  deviceTimeZone,
  PERSON_TIME_ZONE_PROP,
} from "@openbot/shared/person-time-zone";
import { type ReactNode, useEffect, useMemo } from "react";
import { preloadSettingsCards } from "@/components/settings-tools/lazy-cards";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import { noteRuntimeError } from "@/lib/channels/unsent-record";
import { withClientName } from "@/lib/client";
import { useDeploymentCapabilities } from "@/lib/deployment/capabilities-read";
import { useRedesign } from "@/lib/deployment/queries";
import { apiUrl } from "@/lib/embed/config";
import {
  organizationHeaders,
  useCurrentOrganizationId,
} from "@/lib/organizations/current";
import { heldRunReport } from "@/lib/requests/held-for";
import { generativeUiProviderOptions } from "./a2ui";
import { ActiveBotProvider } from "./active-bot";
import { ArtifactCommentTools } from "./artifact-comment-tools";
import { ArtifactTools } from "./artifact-tools";
import { BotOffers } from "./bot-offer";
import { BotTools } from "./bot-tools";
import { CheckInOfferTool } from "./check-in-offer-tool";
import { CodingTools } from "./coding-tools";
import { ComputerTools } from "./computer-tools";
import { DRAWN_CARDS_PROP, drawnCards, type OfferedHere } from "./drawn-cards";
import { EscalationTool } from "./escalation-tool";
import { FirstRunSourceProvider } from "./first-run-source";
import { GalleryTools } from "./gallery-tools";
import { GenerateImageTool } from "./generate-image-tool";
import { GENERATIVE_UI_DESIGN_SKILL } from "./generative-ui";
import { HandoffTool } from "./handoff-tool";
import { LookCardTool } from "./look-card-tool";
import { MemoryTools } from "./memory-tool";
import { MorningBriefTool } from "./morning-brief-tool";
import { NextStepTool } from "./next-step-tool";
import { OrchestrationTools } from "./orchestration-tools";
import { OwnBrowserTools } from "./own-browser-tools";
import { PlanTool } from "./plan-tool";
import { RunPausedTool } from "./run-paused-tool";
import { SANDBOXED_FRAME_RENDERERS } from "./sandboxed-frame";
import { SandboxedTools } from "./sandboxed-tools";
import { SendFileTool } from "./send-file-tool";
import { SignInTool } from "./sign-in-tool";
import { SkillTools } from "./skill-tools";
import { SurfaceLifecycle } from "./surface-lifecycle";

/**
 * The CopilotKit client, wrapped once for the whole authenticated app.
 *
 * `credentials: "include"` is the load-bearing part. OpenBot authenticates with a Better Auth
 * session cookie, and the runtime endpoint sits behind the same guard as every other API route, so
 * without it every run is rejected as anonymous while the rest of the app looks signed in.
 *
 * The URL is relative, like every other call in the app, so the Vite dev proxy and a single-origin
 * deployment both work without a build-time base URL to get wrong.
 *
 * There is no `publicApiKey`. The Intelligence key and licence token are deployment secrets held by
 * the server; a browser never sees them (the API's `deployment`, which the app reads what it may do
 * from, is a projection of the runtime rather than the runtime itself).
 */
export function CopilotProvider({ children }: { children: ReactNode }) {
  // Read again by itself after a failure, so a failed read at load never costs the visit OpenBot's
  // generated interfaces or their design guidance (capabilities-read.ts).
  const { data: capabilities } = useDeploymentCapabilities();
  /*
   * Bot Admin's cards and the license's are declared only where the server offers them
   * (`drawn-cards.ts`): everywhere else a run carries what it always carried. Each changes once at
   * most, when its answer comes in; the license's is in before this is drawn (routes/_authed.tsx).
   */
  const botAdmin = useBotAdmin();
  const licence = capabilities?.licenceStatus === true;
  const redesign = useRedesign();
  const properties = useMemo(
    () => runProperties(deviceTimeZone(), { botAdmin, licence, redesign }),
    [botAdmin, licence, redesign],
  );
  /*
   * Every runtime request names the organization this tab is working in. The session works in one
   * organization for every tab, so a tab left in one after a switch in another wrote its message
   * where it said and ran the Bot where the session said, which had no such Bot. The server runs
   * it in the one named, when the person is a member of it.
   */
  const organization = useCurrentOrganizationId();
  // The settings cards load once the page has drawn, so a conversation draws one at once
  // (components/settings-tools/lazy-cards.tsx).
  useEffect(() => {
    void preloadSettingsCards();
  }, []);
  // And this app, as every request to OpenBot names it (lib/client.ts).
  const headers = useMemo(
    () => withClientName(organizationHeaders(organization)),
    [organization],
  );

  return (
    <CopilotKitProvider
      enableInspector={false}
      onError={reportCopilotError}
      runtimeUrl={apiUrl("/api/copilotkit")}
      credentials="include"
      headers={headers}
      properties={properties}
      // OpenBot's catalog, on every run unless the server has said no: while the answer isn't in
      // too, so a read of it that failed never leaves a turn unable to draw (a2ui.ts).
      {...generativeUiProviderOptions(capabilities?.generativeUi)}
      // A generated interface is drawn by OpenBot's own frame, which loads no picture from another
      // host (sandboxed-frame.tsx). Ahead of the SDK's renderer, so it is the one used.
      renderActivityMessages={SANDBOXED_FRAME_RENDERERS}
      /*
       * Unlike the catalog above, passed only when this deployment is known to have the capability,
       * and this is the load-bearing part rather than a tidiness. The SDK reads generative UI as on when EITHER the runtime says
       * so OR this prop is present at all, so passing it unconditionally would switch the browser
       * half on in a deployment that had switched the server half off. The Bot would then be offered
       * the tool, generate a whole interface, and nothing would draw it, because the events that
       * paint one come from the runtime middleware this deployment declined to run.
       *
       * Absent, the SDK asks the runtime and believes the answer, which is the behaviour we want
       * while this query is still in flight.
       *
       * The object carries guidance only. It does not turn anything on that the server has not
       * already turned on; it replaces the SDK's shadcn-flavoured house style with OpenBot's.
       */
      {...(capabilities?.generativeUi
        ? { openGenerativeUI: { designSkill: GENERATIVE_UI_DESIGN_SKILL } }
        : {})}
    >
      {/*
        First, before anything can read a surface: one part of a drawn answer that the browser can't
        show leaves the rest drawn and the surface open to a fix. See surface-lifecycle.ts.
      */}
      <SurfaceLifecycle />
      {/* Computer tools act on the Bot that made the call, which is usually the one on screen. */}
      <ActiveBotProvider>
        {/* Each run is offered its own Bot's tools, never the screen's; see bot-offer.ts. */}
        <BotOffers />
        <ComputerTools />
        {/* The private sign-in request: a card whose form posts to the server, never to the Bot. */}
        <SignInTool />
        {/*
          Draws a Bot bringing in another Bot. Registers no tool: `message_bot` runs on the server,
          where the grant and the caps are. A hop that happens off-screen is the thing to avoid.
        */}
        <HandoffTool />
        <EscalationTool />
        {/* A Bot handing work into a task thread, reacting, or giving a thread's link. Server-run. */}
        <OrchestrationTools />
        {/* A Bot making, changing, finding, exporting and sharing artifacts. Answered on the server. */}
        <ArtifactTools />
        {/* A Bot offering a check-in on what the two of them just looked at. Runs on the server. */}
        <CheckInOfferTool />
        {/* A Bot raising something for the person, with Work on it and Hide. Runs on the server. */}
        <NextStepTool />
        {/* The Chief of Staff's morning brief, said in its conversation by OpenBot. Server-run. */}
        <MorningBriefTool />
        <LookCardTool />
        {/* A Bot saving to the person's memory, and their one press to confirm it. Server-run. */}
        <MemoryTools />
        {/* A Bot making a picture: its card, from the call and its stored answer. Runs on the server. */}
        <GenerateImageTool />
        {/* A Bot sending a file with its contents: the file's card, from its stored answer. Server-run. */}
        <SendFileTool />
        {/* A Bot working in the person's own signed-in browser: the page's card. Runs on the server. */}
        <OwnBrowserTools />
        {/* A Bot's checklist of a long job, open while it runs. Answered on the server. */}
        <PlanTool />
        {/* A Bot reading, answering and resolving comments on an artifact. Runs on the server. */}
        <ArtifactCommentTools />
        {/* A coding harness Bot's own tools, which it runs itself: commands, diffs and its plan. */}
        <CodingTools />
        {/*
          A run nobody was watching, paused at its limit: Keep going or Stop here, answered as an
          approval card is. Never offered to a Bot; OpenBot puts the call on the run.
        */}
        <RunPausedTool />
        {/* Gallery tools are registered once; their handlers ask about the Bot that made the call (see botOfCall). */}
        <GalleryTools />
        {/* Browser-authored components use the same component grants as the compiled gallery. */}
        <SandboxedTools />
        {/* Offered only on a Bot holding the skill-creator skill; see skill-tools.tsx. */}
        <SkillTools />
        {/*
          Making a coworker from a conversation. Registers nothing unless the declared Bot holds the
          `bot-creator` skill, so most runs are not offered these four tools at all.
        */}
        <BotTools />
        {/* A new conversation's first run is built from this page's CopilotKit; see first-run.ts. */}
        <FirstRunSourceProvider>{children}</FirstRunSourceProvider>
      </ActiveBotProvider>
    </CopilotKitProvider>
  );
}

/**
 * What CopilotKit reports as an error, logged as its own handler logs it (the same line), except a run
 * the server held for a request waiting on the person (REQUEST_WAITING, lib/requests/held-for.ts): an
 * expected outcome, answered on the page with the request brought forward and the words kept in the
 * box, never an error in the console.
 */
export function reportCopilotError(event: {
  error: Error;
  code: string;
  context: Record<string, unknown>;
}): void {
  if (heldRunReport(event)) return;
  // Kept a moment, so a send the client turned down is recorded with why (channels/unsent-record.ts).
  noteRuntimeError(event.code, event.error?.name);
  console.error(
    `[CopilotKit] Error (${event.code}):`,
    event.error,
    event.context ?? {},
  );
}

/**
 * What every run this browser starts carries for the server, as its `forwardedProps`: the person's
 * IANA time zone, so a Bot's "today" and "9am" are theirs and not UTC (nothing when the device cannot
 * say, and the server then gives the date in UTC; see `person-time-zone.ts`), and the cards this app
 * draws, so a Bot is never told of a card the person can't see (`drawn-cards.ts`), Bot Admin's and
 * the license's only where they are offered.
 */
export function runProperties(
  timeZone: string | undefined,
  offered: OfferedHere,
): Record<string, unknown> {
  return {
    ...(timeZone ? { [PERSON_TIME_ZONE_PROP]: timeZone } : {}),
    [DRAWN_CARDS_PROP]: drawnCards(offered),
  };
}
