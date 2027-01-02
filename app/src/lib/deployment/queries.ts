import {
  type ClientKind,
  type Compatibility,
  compatibility,
  RELEASE,
} from "@openbot/shared/client-version";
import {
  type EnsureQueryDataOptions,
  isCancelledError,
  type Query,
  QueryClient,
  QueryClientContext,
  type QueryFunctionContext,
  type QueryKey,
  QueryObserver,
  queryOptions,
  timeoutManager,
  useQuery,
} from "@tanstack/react-query";
import { useContext, useMemo } from "react";
import type { Deployment } from "@/lib/api/generated/model";
import { getDeployment } from "@/lib/api/generated/organization-settings/organization-settings";
import { listOrganizations } from "@/lib/api/generated/organizations/organizations";
import { DEPLOYMENT_ORGANIZATION } from "@/lib/api/request";
import {
  type AttachmentLimits,
  attachmentLimitsFrom,
  DEFAULT_ATTACHMENT_LIMITS,
} from "@/lib/channels/attachments";
import { askServedBuild, thisBuild } from "@/lib/chunk-recovery";
import { ClientError } from "@/lib/client";
import {
  DesignUnknownError,
  designAnswered,
  designOf,
} from "@/lib/deployment/design-unknown";
import {
  rememberDesign,
  rememberedDesign,
} from "@/lib/deployment/remembered-design";
import { connectionLost } from "@/lib/desktop/connection-lost";
import { desktopShell } from "@/lib/desktop/shell";
import { inDesktopCookieMode } from "@/lib/desktop/window-sign-in";
import { noteKindsSent } from "@/lib/live/hinted";
import {
  QUIET_WHILE_BUSY_MS,
  READ_FOR_OTHERS,
  tooManyRequests,
} from "@/lib/load-failure";
import { currentOrganizationId } from "@/lib/organizations/current";
import { KEPT_WHILE_OPEN } from "@/lib/route-data";
import { readSettled } from "@/lib/settled-read";

/**
 * What this deployment can do, as the server is willing to say it.
 *
 * A projection, not the runtime. The API's `deployment` is readable before anybody has signed in,
 * so only fields somebody may know unauthenticated appear on it; the Intelligence contract and every
 * deployment secret stay on the server.
 */
export type DeploymentCapabilities = {
  /**
   * Whether a Bot may answer with an interface it wrote itself.
   *
   * Read by the browser because the browser owns half of this capability: the SDK's provider is what
   * offers the model the tool that generates one. A deployment that turned the server half off while
   * the browser kept offering the tool would have Bots writing whole interfaces that nothing draws,
   * so both halves read this one answer.
   */
  generativeUi: boolean;
  /**
   * Whether to show the banner offering help self-hosting OpenBot. A fork that runs OpenBot for its
   * own organization turns it off with OPENBOT_SELF_HOST_BANNER=false, and the server answers false
   * for a deployment on a paid Intelligence plan.
   */
  selfHostBanner: boolean;
  /**
   * Whether this OpenBot looks for newer releases of itself and tells its admins when one is out
   * (`lib/openbot-update/queries.ts`). Only an OpenBot a company runs itself does, where its check
   * wasn't turned off. Absent from a server older than it, which reads as false: nothing is asked.
   */
  openbotUpdates?: boolean;
  /**
   * Whether this OpenBot runs on a license its admins can read (`lib/licence/queries.ts`): one a
   * company runs itself. Absent from a server older than it, which reads as false: nothing is asked.
   */
  licenceStatus?: boolean;
  /**
   * Whether this app counts its loads with OpenBot by CopilotKit's usage pixel (Scarf,
   * `lib/usage-pixel`): true only on OpenBot Cloud and the OpenBot that OpenBot Desktop runs, as the
   * server decides. Absent from an older server, and from every OpenBot a company runs itself, which
   * read as false: nothing is loaded and nothing is sent.
   */
  usagePixel?: boolean;
  /**
   * The features this OpenBot doesn't have set up where it runs, and who sets them up: `openbot` on
   * OpenBot Cloud, where nobody in an organization can, `admin` elsewhere. Read through the one rule
   * for every gate (`lib/feature-gates`). Absent from a server older than it: each gate then reads
   * its feature where it did before.
   */
  notSetUp?: { features: string[]; setUpBy: "admin" | "openbot" };
  /**
   * Whether this is somebody trying OpenBot on their own machine rather than an organization's
   * deployment: single-user mode on the server, which only a local, unreachable install can be in.
   */
  localEvaluation: boolean;
  /**
   * Which product this is. `personal` is one person on their own machine, who is its admin, with
   * what they use most of Admin under Settings too. A server from before the switch reads as `team`.
   */
  edition: "team" | "personal";
  /**
   * Whether an app's sign-in can come back to a page that closes the window it ran in
   * (`returnTo: window`), which OpenBot embedded in another app's page asks for
   * (lib/plugins/consent-tab.ts). Absent from a server older than it.
   */
  windowConnections?: boolean;
  /**
   * Whether an admin can mark a server added by its address to be reached as the signed-in person
   * through the app OpenBot is part of (`hostToken` on replaceApp): embedded sign-in with the key
   * OpenBot signs its assertions with. Absent from a server older than it.
   */
  hostTokenApps?: boolean;
  /**
   * Whether a message typed while a Bot works reaches it at its next step (sendMidTurnMessage), as
   * Claude Code and Codex take one. Absent from a server older than it, where what is typed mid-turn
   * waits for the turn to end, as before.
   */
  midTurnMessages?: boolean;
  /**
   * Whether a working task can be told more in the person's words from its work item (redirectTask).
   * Absent from a server older than it, where a work item offers no Redirect.
   */
  taskRedirect?: boolean;
  /**
   * Whether an event from an app can wake a Bot's proactive check (the Event wake-ups operations).
   * Absent from a server older than it, where a check looks only on its schedule, and a Bot's
   * Proactivity tab offers no Wakes when.
   */
  eventWakeUps?: boolean;
  /**
   * Whether something a Bot found opens on a page of its own, where the person's first reply starts
   * its conversation (workOnCheckInItem's `reply`). Absent from a server older than it, and false
   * where Work on it makes tasks: an item then opens where it did before.
   */
  itemConversations?: boolean;
  /**
   * Whether each person has one main chat per Bot, with subthreads started from it and who drives
   * each (openMainConversation, createSubthread, take over and hand back). Absent from a server older
   * than it, where a Bot opens on a new conversation as before.
   */
  mainConversations?: boolean;
  /**
   * Whether listConversations and listArtifacts read their narrowing filters, `botId` on artifacts
   * among them. Absent from a server older than it, which lists every artifact whatever is asked.
   */
  listFilters?: boolean;
  /**
   * Whether an artifact keeps the drawing it was made from (its source's `surfaceId`) and
   * listArtifacts finds it by `conversationId` and `surfaceId`: the canvas's Open artifact. Absent
   * from a server older than it, which keeps no drawing and lists every artifact for them.
   */
  artifactsFromDrawings?: boolean;
  /**
   * Whether searchConversationFiles answers: the files and artifacts of every conversation the
   * caller is in, found by their names (the search menu's Files and artifacts). Absent from a server
   * older than it, which is never asked.
   */
  fileSearch?: boolean;
  /**
   * Whether the audit trail's list and export take `search`, so the Activity page's search box asks
   * the server over the whole trail and Export CSV holds what the table shows. Absent from a server
   * older than it, which ignores `search`: there the box narrows only the rows already loaded.
   */
  auditSearch?: boolean;
  /**
   * Whether the server narrows the audit trail by outcome, by what started each event and to events
   * about no Bot (`outcome`, `startedBy`, `noBot`), so the personal edition's Activity asks it for its
   * Outcome, Bot and Started by filters and Export CSV holds what the table shows. Absent from a
   * server older than them, which ignores them: there those filters narrow only the rows loaded.
   */
  auditFacets?: boolean;
  /**
   * The artifacts host's origin (`https://artifacts.open.bot`), where an artifact's link opens, or
   * undefined where there is none or the server is older than it. A link to an artifact there opens
   * in the app instead (lib/artifacts/artifact-links.ts), where the person is already signed in.
   */
  artifactsOrigin?: string;
  /**
   * Where people open this OpenBot's web app (`https://my.open.bot`), from the server's `appUrl`, or
   * undefined from a server older than it. Every link the app hands to somebody else is written on
   * it (lib/public-address.ts), never on the address this window is served from.
   */
  appOrigin?: string;
  transcription?: boolean;
  voice?: boolean;
  /** Whether a Bot can run inside OpenBot, with no address of its own. */
  builtInBots?: boolean;
  /**
   * Whether this OpenBot can give a Bot a computer of its own at all.
   *
   * Only where its computers are made one at a time (the supervisor, or a cluster's sandboxes).
   * Whether the signed-in person may is a different question, answered by the "Isolated Bots"
   * switch in `myCapabilitiesQueryOptions`.
   */
  isolatedBots?: boolean;
  /**
   * Whether this OpenBot has computers for Bots at all.
   *
   * Not `isolatedBots`: an OpenBot whose Bots share one computer has computers and gives no Bot one
   * of its own. False only when the server says so. Without computers a Bot has no screen, terminal
   * or sign-in to a website, and the server refuses every call about one, so a screen reads this
   * and says so in place of asking.
   */
  botComputers?: boolean;
  /**
   * Whether this OpenBot lists the sites a person signed a Bot's browser in to, and signs it out of
   * one (`lib/bot-browser/queries.ts`). Absent from a server older than it, where neither is offered.
   */
  botBrowserSignIns?: boolean;
  /**
   * Whether this OpenBot keeps the console and network log of a Bot's browser, which the person reads
   * in the browser's Developer tools panel (`lib/bot-browser/queries.ts`). Absent from a server older
   * than it, where the panel is not offered.
   */
  botBrowserLogs?: boolean;
  /**
   * Whether a person who took over a Bot's browser to sign in can go back to the private sign-in
   * form (`backToSignInForm`). Absent from a server older than it, where the take-over is answered
   * only by signing in by hand or cancelling.
   */
  signInBackToForm?: boolean;
  /**
   * Whether people sign in through the hosted sign-in, with their account with OpenBot by
   * CopilotKit: a hosted OpenBot. There an invitation is an email from OpenBot by CopilotKit, accepted
   * from that email, with no OpenBot link that accepts it.
   */
  hostedSignIn?: boolean;
  /**
   * The kinds of change this server sends as a hint on the conversation events socket. A list fed by
   * one of them is read again on the hint instead of on a timer (`lib/live/hinted.ts`). Empty from a
   * server that does not say, which every list is polled for, slowly.
   */
  dataChanged?: readonly string[];
  /**
   * Whether a Bot's computer step may go to the server's gate by reference: its run and its call,
   * without the conversation, which the server reads from what it kept of the run
   * (`frontendStepReference`). False from a server that doesn't say, which takes only the whole
   * conversation.
   */
  computerStepsByReference?: boolean;
  /**
   * Whether a run may carry its tools, its context and its generative UI catalog by reference,
   * each named by its hash once the server holds it (`lib/copilot/run-parts.ts`). False from a
   * server that doesn't say, which takes only whole runs.
   */
  runPartsByReference?: boolean;
  /**
   * Whether, besides those, a run may name the large pieces of its state by hash: the server keeps
   * the state every run ends on (`lib/copilot/run-parts.ts`). False from a server that doesn't say,
   * which takes the state only whole.
   */
  runStateByReference?: boolean;
  /**
   * Whether, besides those, a run may leave out the older part of its conversation, which the
   * server puts back from the stored history (`lib/copilot/run-parts.ts`). Only then is a long
   * conversation read and held a page at a time (`lib/copilot/thread-messages.ts`). False from a
   * server that doesn't say, which takes every message, so the whole conversation is read.
   */
  runHistoryByReference?: boolean;
  /**
   * Whether a new conversation's first run may go with the request that makes it (createConversation's
   * `run`), so the Bot starts answering without a second round trip (`lib/channels/first-run.ts`).
   * False from a server that doesn't say, which refuses `run`: the screen posts the first run itself.
   */
  firstRunInCreate?: boolean;
  /**
   * Whether createSubthread takes its first run too, and both creates take the pick made before the
   * conversation existed (`model`), saved before that run starts (`lib/copilot/first-run-send.ts`).
   * False from a server that doesn't say, which refuses either: the pick is saved, and the screen
   * posts the run, as before.
   */
  firstRunWithPicks?: boolean;
  /**
   * Whether this OpenBot keeps the Windows computers it makes for people (`listWindowsComputers`),
   * even while it can't make one right now. False from a server that doesn't say, where those
   * operations answer 404: a screen shows nothing about them and doesn't ask.
   */
  managedWindowsComputers?: boolean;
  /**
   * Whether an organization here may let people make their own Windows computer: Admin's switch for
   * it (`getWindowsComputerSettings`) and the person's Create on their Windows computer page
   * (`createMyWindowsComputer`, offered where `canCreate` says). False from a server that doesn't
   * say, where those operations answer 404: no switch is drawn and nothing is asked.
   */
  windowsComputerSelfService?: boolean;
  /**
   * Whether this OpenBot keeps how many tokens its model calls used: Admin's Usage and a person's
   * own in Settings are drawn only then. False from a server that doesn't say, which answers no
   * report, so a newer app never asks an older server for one.
   */
  tokenUsage?: boolean;
  /**
   * Whether an organization's admins can write instructions every Bot in it follows
   * (`getOrganizationInstructions`): Admin's screen for them, and the person's own instructions
   * showing them, are drawn only then. False from a server that doesn't say, which answers 404.
   */
  organizationInstructions?: boolean;
  /**
   * Whether a person can report a bug, which goes to CopilotKit. False only where whoever runs this
   * OpenBot switched bug reporting off: then no screen offers Report a bug. A server that doesn't
   * say takes reports, as every one did before the switch.
   */
  bugReports?: boolean;
  /**
   * Whether the person who started a conversation with one Bot can carry it on with another
   * (`conversationBotChange`), the whole conversation going to the new Bot. False from a server that
   * doesn't say, which refuses it: the composer offers no Bot to switch to there.
   */
  conversationBotChange?: boolean;
  /**
   * Whether a list can be changed an entry at a time (`listEntryChanges`): a team's models, the teams
   * an app or a skill is granted to, where each kind of update goes, and the model and connector
   * allowlists. False from a server that doesn't say: a change there sends the whole list, worked
   * out from the list as last read.
   */
  listEntryChanges?: boolean;
  /**
   * Whether a change to a Bot may name only what changes (`partialBotChanges`), every field it leaves
   * out keeping its value. False from a server that doesn't say, which needs the name, title, what it
   * does and visibility on every change: a change there sends those as the Bot was last read.
   */
  partialBotChanges?: boolean;
  /**
   * Whether a skill may be changed naming only what changes (`partialSkillChanges`, `updateSkill`),
   * its tools one at a time. False from a server that doesn't say, which answers 405 to it: a change
   * there saves the whole skill with `replaceSkill`, as before.
   */
  partialSkillChanges?: boolean;
  /**
   * Whether a goal's trigger runs a sample (`triggerSamples`, `runGoalTriggerSample`). False from a
   * server that doesn't say, which doesn't serve it: a trigger there offers no Run sample.
   */
  triggerSamples?: boolean;
  /**
   * Whether a person's own skills reach the Bots they own by themselves, and a switch off on one Bot
   * holds in their own conversations with it too (`skillsReachEveryBot`). False from a server that
   * doesn't say, where a skill is on only for the Bots it is switched on for.
   */
  skillsReachEveryBot?: boolean;
  /**
   * Whether replaceApp on a server already here may leave out its title and url, each kept as the
   * server has it (`partialAppChanges`). False from a server that doesn't say, which needs both on
   * every replaceApp: a change there sends them as the server was last read.
   */
  partialAppChanges?: boolean;
  /**
   * Whether replaceApp takes who a server is for (`replaceAppVisibility`), written in the one write
   * that adds it. False from a server that doesn't say, which refuses it: there the add is followed
   * by updateApp's visibility, as before.
   */
  replaceAppVisibility?: boolean;
  /**
   * Whether a network policy can be changed in part (`partialNetworkPolicyChanges`, updateNetworkPolicy),
   * every part a change leaves out keeping its value. False from a server that doesn't say: a change
   * there sets the whole policy, as the dialog holds it.
   */
  partialNetworkPolicyChanges?: boolean;
  /**
   * Whether the Windows programs list takes only what changes (`partialWindowsAllowlistChanges`): the
   * switch alone, or one program added or taken off. False from a server that doesn't say, which
   * needs the switch and the whole list on every change: a change there sends both as last read.
   */
  partialWindowsAllowlistChanges?: boolean;
  /**
   * Whether a component's draft can be changed in part (`partialComponentDraftChanges`,
   * updateComponentDraft). False from a server that doesn't say: a change there saves the whole
   * draft, as last read.
   */
  partialComponentDraftChanges?: boolean;
  /**
   * Whether a conversation search can leave out its Bots' names (`match=words` on
   * listConversations), so the Bots search lists the conversations that match by their own words
   * beside the Bots. False from a server that doesn't say: there the Bots search finds Bots alone.
   */
  conversationSearchWords?: boolean;
  /**
   * Whether this OpenBot keeps which message a conversation's line is (`messageId` on
   * recordConversationActivity) and names it on a search's results (`matchedMessage`), so a found
   * conversation opens at that message and quotes it. False from a server that doesn't say: there the
   * app sends no id (an older server refuses one) and guesses the quoted line itself.
   */
  conversationActivityMessageId?: boolean;
  /**
   * Whether the server lists the new design's subthreads itself (`subthreads` on listConversations),
   * the list the sidebar reads. False from a server that doesn't say.
   */
  subthreadList?: boolean;
  /**
   * Whether a search (`q`) may go with `subthreads`: everything the sidebar lists, main chats
   * included, matched by the sidebar's own titles. False from a server that doesn't say, which
   * refuses the two together: there search reads the conversations it always did.
   */
  subthreadSearch?: boolean;
  /**
   * Whether this OpenBot lists a conversation's files, artifacts, links and the sites its Bots read
   * (`conversationFiles`, listConversationFiles), so the conversation's header offers Files and
   * links. False from a server that doesn't say: there the button isn't drawn.
   */
  conversationFiles?: boolean;
  /**
   * Whether this OpenBot says, before an admin locks the organization's apps down, how many Bots
   * would lose which apps (`appsLockDownPreview`, previewAppsLockDown), and takes them off those
   * Bots when it locks down. False from a server that doesn't say: there the dialog asks for no
   * count, because none is taken back there either.
   */
  appsLockDownPreview?: boolean;
  /**
   * Whether this OpenBot says, before every other narrowing of who may give an app, how many Bots
   * would lose which apps (`appsNarrowingPreview`, previewAppsNarrowing): an app kept to admins,
   * teams taken off an app, and a team deleted. False from a server that doesn't say: there those
   * changes ask for no count.
   */
  appsNarrowingPreview?: boolean;
  /**
   * Whether it also says so for the rest of the narrowings an app's settings make
   * (`appsNarrowingPreviewAllChanges`): an app set back to the default, Every Bot turned off, and a
   * server made just the caller's. False from a server that doesn't say: there those ask nothing new.
   */
  appsNarrowingPreviewAllChanges?: boolean;
  /**
   * Whether taking teams off a skill, and deleting a team, say first how many Bots lose which skills
   * (`skillsNarrowingPreview`). False from a server that doesn't say: there taking teams off a skill
   * asks for no count.
   */
  skillsNarrowingPreview?: boolean;
  /**
   * Whether giving a connector its first teams says first how many Bots lose it
   * (`appsNarrowingPreviewFirstTeams`): open to every owner before, it is kept to those teams' people
   * after. False from a server that doesn't say: there that save asks for no count.
   */
  appsNarrowingPreviewFirstTeams?: boolean;
  /**
   * The event sources whose events this OpenBot matches to a goal's subscriptions
   * (`goalEventSources`): all New routine offers under "When something happens", and the ones a
   * goal's Events say start it. A server that doesn't say matches GitHub's alone, as every server
   * before it did.
   */
  goalEventSources?: readonly string[];
};

/** What a server too old to say `goalEventSources` matches to a goal's subscriptions: GitHub's events. */
export const GOAL_EVENT_SOURCES_BEFORE: readonly string[] = ["github"];

/**
 * Whether this page is OpenBot Desktop's window served from this computer: by the OpenBot it runs here, or through
 * its relay to an OpenBot that runs somewhere else. Both admit a request only by the window's own cookie (the
 * install's, or the relay's), so nothing is ever asked there without the page's cookies. Not Desktop's window
 * signed in at an OpenBot's own address, which is a browser like any other (`inDesktopCookieMode`).
 *
 * THROUGH THE RELAY TOO. Asked as nobody there, the relay refused the read, took the request for the window having
 * lost its cookie, and the desktop app loaded the window again: on every page load, whenever the person's
 * organization wasn't known yet, and in the middle of a Bot's task when its read was answered "not found" (OpenBot
 * Desktop 1.2.22 on OpenBot Cloud, while Cloud was being updated). There is no "nobody" through the relay anyway: it
 * signs every request of OpenBot's API in.
 */
function servedFromThisComputer(): boolean {
  return desktopShell() !== null && !inDesktopCookieMode();
}

/**
 * The API's `deployment`, asked where the server answers it.
 *
 * Signed in, it is answered in an organization the person is a member of and not found in any
 * other, `default` included, as every address under an organization is. Nobody signed in reads it
 * at `default`, which the sign-in screen asks before there is anybody to ask as. So it is asked in
 * the organization the person works in once that is known. Before, it is asked at `default` as
 * nobody, without the page's cookies: answered to anybody, so a person who is signed in and not a
 * member of `default` is never told "not found" on the way in. The facts are the deployment's, the
 * same asked as anybody or in any organization.
 *
 * Inside OpenBot Desktop's window served from this computer (`servedFromThisComputer`), on the
 * OpenBot it runs or through its relay, it is asked with the page's cookies, which the window is
 * admitted by; the person is in `default` on this computer's OpenBot. Told "not found", it is asked
 * in one of their own.
 *
 * SIGNED OUT, THE TAB STILL KNOWS THE ORGANIZATION IT WORKED IN, and on a hosted OpenBot with many
 * organizations that one tells nobody it exists. Asked there after Sign out, the sign-in screen was
 * told "not found" and drew the router's error in its place. Told "not found" in the organization
 * it knows (signed out since, or no longer in it), it is asked the way it is before signing in.
 */
/**
 * `deployment` at `default`, asked as nobody: without the page's cookies.
 *
 * ONE OPENBOT REFUSES NOBODY: a single-user one in a container, which answers only a browser that
 * came in through its entry address, and knows that browser by a cookie (the server's
 * request-trust.ts). Asked without cookies it said "permission denied", on every page, to the very
 * browser it had let in: no deployment facts, so no release check and no attachment limits, and a
 * failed request in the console each time. That refusal is about the browser, not about a person,
 * so the page asks once more with its cookies. Any other OpenBot answers the first ask.
 *
 * A BROWSER THAT CAME IN THROUGH THE ENTRY ADDRESS ASKS WITH ITS COOKIES FIRST. The install's own
 * cookie is one the page cannot read, so beside it the entry address sets one the page can
 * ({@link INSTALL_ENTERED_COOKIE}), saying only that it came in there. Seen in the owner
 * click-through of 10 Dec 2026: the first ask, without cookies, was refused on every load, two red
 * 403s in the console each time. Told "not found" with them (the cookie outlived the install, and
 * the person is signed in elsewhere, or another OpenBot on this host set it: a browser keeps cookies
 * by host, not port), it is asked as nobody, as on any other OpenBot.
 */
async function asNobody(options: {
  signal?: AbortSignal;
  fallback: string;
}): Promise<Deployment> {
  if (cameInThroughEntryAddress()) {
    try {
      return await getDeployment(DEPLOYMENT_ORGANIZATION, options);
    } catch (error) {
      if (!(error instanceof ClientError) || error.status !== 404) throw error;
    }
  }
  try {
    return await getDeployment(DEPLOYMENT_ORGANIZATION, {
      ...options,
      credentials: "omit",
    });
  } catch (error) {
    if (!(error instanceof ClientError) || error.status !== 403) throw error;
    return getDeployment(DEPLOYMENT_ORGANIZATION, options);
  }
}

/**
 * The cookie a single-user OpenBot's entry address (`/api/install/enter`) sets beside the install's
 * own, which the page can read. It carries no secret: only that this browser came in there.
 */
export const INSTALL_ENTERED_COOKIE = "openbot_install_entered";

function cameInThroughEntryAddress(): boolean {
  if (typeof document === "undefined") return false;
  return document.cookie
    .split(";")
    .some((pair) => pair.trim().startsWith(`${INSTALL_ENTERED_COOKIE}=`));
}

/**
 * The API's `deployment`, asked of the server once. Only the shared read ({@link deploymentReadQueryOptions})
 * and the connection check (`askWhetherOpenBotAnswers`) call it: every answer taken from the deployment
 * reads it through {@link askDeployment}.
 */
async function readDeployment(options: {
  signal?: AbortSignal;
  fallback: string;
}): Promise<Deployment> {
  const known = currentOrganizationId();
  if (known !== undefined) {
    try {
      return await getDeployment(known, options);
    } catch (error) {
      if (!(error instanceof ClientError) || error.status !== 404) throw error;
      if (servedFromThisComputer()) throw error;
      return asNobody(options);
    }
  }
  if (!servedFromThisComputer()) return asNobody(options);
  try {
    return await getDeployment(DEPLOYMENT_ORGANIZATION, options);
  } catch (error) {
    if (!(error instanceof ClientError) || error.status !== 404) throw error;
    const own = (await listOrganizations({ limit: 1 }, undefined, options))
      .organizations[0];
    // In no organization (removed from the last one): what this OpenBot offers anybody, asked as nobody, so the
    // sign-in screen and the page for somebody in no organization can still offer a way back in.
    if (!own) return asNobody(options);
    return getDeployment(own.id, options);
  }
}

/**
 * THE ONE READ OF THE DEPLOYMENT, SHARED BY EVERY ANSWER TAKEN FROM IT: the design, the capabilities,
 * the attachment limits, what the server offers the person, the sign-in options and the rest. Each of
 * those is its own query, with its own freshness, and each asks through this one
 * ({@link askDeployment}), so callers asking at the same moment, and while it waits to try again, are
 * one request, and it is retried on one schedule: the app's (query-client.ts), once, after an
 * exponential wait drawn at random. Past that, the page that says OpenBot isn't answering asks again
 * (components/layout/unavailable-page.tsx), and that too is one request.
 *
 * SEEN IN REAL USE: the server refused this read as too many requests. Each answer read the
 * deployment itself and retried on its own, so every step of the wait asked the server once per
 * answer on the page.
 *
 * Never fresh: an answer that is read again (a minute on, the tab looked at again, a refusal that says
 * it changed) asks the server again, whatever freshness the client gives queries by default. Keyed by
 * the organization it is asked in (`readDeployment`): signed out, `default`.
 */
export function deploymentReadQueryOptions() {
  return queryOptions({
    queryKey: deploymentKeys.read(currentOrganizationId()),
    staleTime: 0,
    // Refused 429, asked again quietly on one schedule until answered; each answer says busy itself.
    meta: READ_FOR_OTHERS,
    queryFn: ({ signal }) =>
      readDeployment({
        signal,
        fallback: "Couldn't load what OpenBot can do.",
      }),
  });
}

/** A count that moves on at each invalidation and each read begun, to tell which came first. */
let moment = 0;
/** When each query was last invalidated, and when each read of the deployment began, as `moment`s. */
const invalidatedAt = new WeakMap<Query, number>();
const begunAt = new WeakMap<Query, number>();
const noting = new WeakSet<QueryClient>();

/** Keep, for `client`, when each query is invalidated and each read of the deployment begins. */
function noteChanges(client: QueryClient): void {
  if (noting.has(client)) return;
  noting.add(client);
  client.getQueryCache().subscribe((event) => {
    if (event.type !== "updated") return;
    if (event.action.type === "invalidate")
      invalidatedAt.set(event.query, ++moment);
    else if (
      event.action.type === "fetch" &&
      event.query.queryKey[0] === deploymentKeys.all[0] &&
      event.query.queryKey[1] === "read"
    )
      begunAt.set(event.query, ++moment);
  });
}

/**
 * AN ANSWER READ AGAIN BECAUSE IT CHANGED IS NEVER TAKEN FROM A READ BEGUN BEFORE THE CHANGE. An
 * answer is invalidated when the server has just said it changed (a refusal for Bot Admin,
 * query-client.ts and lib/bot-admin/refused.ts). Joined to the read already on its way, it took the
 * old answer and kept it as fresh. Here it waits for that read to land, and the read after it is
 * begun afresh, one read shared by every answer waiting the same way.
 *
 * FOUND IN REVIEW (1 Jan 2027). The one read stays shared at every other time, as page loads ask.
 */
async function readBegunSince(
  client: QueryClient,
  readKey: QueryKey,
  asker: QueryKey,
  signal: AbortSignal,
): Promise<void> {
  const cache = client.getQueryCache();
  const asking = cache.find({ queryKey: asker, exact: true });
  const read = cache.find({ queryKey: readKey, exact: true });
  const changed = asking ? invalidatedAt.get(asking) : undefined;
  if (
    !read ||
    changed === undefined ||
    read.state.fetchStatus !== "fetching" ||
    (begunAt.get(read) ?? 0) > changed
  )
    return;
  await new Promise<void>((landed) => {
    const finish = () => {
      signal.removeEventListener("abort", finish);
      stop();
      landed();
    };
    const stop = cache.subscribe((event) => {
      if (event.query !== read) return;
      if (event.type === "removed" || read.state.fetchStatus !== "fetching")
        finish();
    });
    signal.addEventListener("abort", finish, { once: true });
  });
}

/**
 * The deployment, for one answer's query: the shared read ({@link deploymentReadQueryOptions}),
 * joined while it is on its way or waiting to try again, else asked afresh. A failure the server put
 * no sentence to is said in the asker's words (`fallback`), as when each asked on its own.
 *
 * The asker's own query sets `retry: false`: the shared read has already tried again, and an answer
 * retrying on its own would ask the server once more for each answer on the page.
 *
 * REFUSED 429, ONLY THE SHARED READ ASKS AGAIN. It is asked again quietly until it is answered. An
 * answer with something to show waits on it, however long, and keeps showing what it had. An answer
 * with nothing to show waits {@link QUIET_WHILE_BUSY_MS} from when it first sees the read refused,
 * then fails with the 429, which its screen draws as the calm sentence. When the read is answered,
 * each answer that failed waiting on it is asked again at once, and fills in.
 *
 * WHILE OPENBOT CAN'T BE REACHED, EACH ANSWER WAITS AS THE SHARED READ DOES: paused
 * ({@link waitingAsTheReadWaits}).
 */
export async function askDeployment(
  { client, signal, queryKey }: QueryFunctionContext,
  fallback: string,
): Promise<Deployment> {
  const shown = client.getQueryState(queryKey)?.data !== undefined;
  const fetched = (options: ReturnType<typeof deploymentReadQueryOptions>) => {
    const read = waitingAsTheReadWaits(
      client,
      options,
      client.fetchQuery(options),
    );
    return shown
      ? read
      : busyAfterQuietWhile({ client, queryKey }, options, read);
  };
  signal.throwIfAborted();
  noteChanges(client);
  const read = deploymentReadQueryOptions();
  await readBegunSince(client, read.queryKey, queryKey, signal);
  signal.throwIfAborted();
  // One observer per answer, so leaving a screen releases just its share.
  // TanStack aborts the transport when the last observer leaves. Only
  // fetchQuery starts the read, so all answers share one retry schedule.
  const observer = new QueryObserver(client, { ...read, enabled: false });
  const leave = observer.subscribe(() => {});
  signal.addEventListener("abort", leave, { once: true });
  try {
    let deployment: Deployment;
    try {
      deployment = await fetched(read);
    } catch (error) {
      // Retry a shared cancellation only while this screen still wants the answer.
      if (!isCancelledError(error)) throw error;
      signal.throwIfAborted();
      deployment = await fetched(read);
    }
    signal.throwIfAborted();
    return deployment;
  } catch (error) {
    if (
      error instanceof ClientError &&
      error.said === undefined &&
      error.message !== fallback
    )
      throw new ClientError(
        fallback,
        error.status,
        error.code,
        error.body,
        error.retryAfterMs,
        error.authenticate,
      );
    throw error;
  } finally {
    signal.removeEventListener("abort", leave);
    if (!signal.aborted) leave();
  }
}

/** The answer asking: its own query's client and key, as TanStack Query hands them over. */
type DeploymentAsker = { client: QueryClient; queryKey: QueryKey };

/**
 * An answer taken from the deployment, for a caller that never waits out a retry (a save deciding
 * what to send, a read deciding how much to ask for): what is held, else asked once, and undefined
 * as soon as the shared read, or this answer, has failed. Its own `retry: false` can't say so: the
 * answer waits on the shared read, which is retried on the app's schedule for every screen.
 *
 * FOUND IN CI, 1 JAN 2027: a Bot's Save, pressed while the deployment read was failing and before
 * its answer had come, waited out the shared read's retries before sending, and its write landed a
 * retry later. The save had asked "once", but only its own answer heard it.
 */
export async function deploymentAnswerOnce<TData, TQueryKey extends QueryKey>(
  client: QueryClient,
  options: EnsureQueryDataOptions<TData, Error, TData, TQueryKey>,
): Promise<TData | undefined> {
  const own = () => client.getQueryState<TData>(options.queryKey);
  const held = own()?.data;
  if (held !== undefined) return held;
  const shared = deploymentReadQueryOptions().queryKey;
  /*
   * This answer failed, or the shared read, or any read of it still waiting to try again (one in
   * another organization's key, say, that this answer still waits on).
   */
  const failed = () =>
    (own()?.fetchFailureCount ?? 0) > 0 ||
    (client.getQueryState(shared)?.fetchFailureCount ?? 0) > 0 ||
    client
      .getQueryCache()
      .findAll({ queryKey: deploymentKeys.reads() })
      .some(
        (read) =>
          read.state.fetchFailureCount > 0 &&
          read.state.fetchStatus === "fetching",
      );
  if (failed()) return undefined;
  return new Promise<TData | undefined>((resolve) => {
    const settle = (answer: TData | undefined) => {
      unsubscribe();
      resolve(answer);
    };
    const unsubscribe = client.getQueryCache().subscribe(() => {
      if (failed()) settle(undefined);
    });
    client
      .ensureQueryData({ ...options, retry: false })
      .then(settle, () => settle(undefined));
  });
}

/**
 * `read`, or failed with the shared read's own failure as soon as that read is paused while the
 * connection is lost (lib/desktop/connection-lost.ts). The answer's own retry rule retries a read that
 * failed while the connection is lost, and that retry waits for the connection: the answer is paused
 * too, as each was when it read the deployment itself, and asks again, joining the read, when OpenBot
 * answers. Joined to the read and left to wait, it stayed on its way for as long as OpenBot was away.
 *
 * FOUND IN CI, 1 JAN 2027: a conversation opened while OpenBot couldn't be reached showed its quiet
 * line, but the capabilities and two more answers stayed on their way, never paused.
 */
function waitingAsTheReadWaits(
  client: QueryClient,
  options: ReturnType<typeof deploymentReadQueryOptions>,
  read: Promise<Deployment>,
): Promise<Deployment> {
  const cache = client.getQueryCache();
  const query = cache.find({ queryKey: options.queryKey, exact: true });
  if (!query) return read;
  return new Promise<Deployment>((resolve, reject) => {
    const waitsForOpenBot = () =>
      query.state.fetchStatus === "paused" && connectionLost(client);
    const stop = cache.subscribe((event) => {
      if (event.query !== query || !waitsForOpenBot()) return;
      stop();
      reject(
        query.state.fetchFailureReason ??
          new Error("OpenBot can't be reached."),
      );
    });
    read.then(
      (deployment) => {
        stop();
        resolve(deployment);
      },
      (error: unknown) => {
        stop();
        reject(error);
      },
    );
  });
}

/**
 * `read`, for an answer with nothing to show: settled as it settles, or failed with its 429 once it
 * has been refused for {@link QUIET_WHILE_BUSY_MS} since this answer first saw it refused. Timed by
 * TanStack Query's own timers, as the read's own waits are. Failed so, the answer is asked again as
 * soon as the read is answered.
 */
function busyAfterQuietWhile(
  asker: DeploymentAsker,
  options: ReturnType<typeof deploymentReadQueryOptions>,
  read: Promise<Deployment>,
): Promise<Deployment> {
  const { client } = asker;
  const cache = client.getQueryCache();
  const query = cache.find({ queryKey: options.queryKey, exact: true });
  return new Promise<Deployment>((resolve, reject) => {
    let timer: ReturnType<typeof timeoutManager.setTimeout> | undefined;
    const refusal = () =>
      tooManyRequests(query?.state.fetchFailureReason)
        ? query?.state.fetchFailureReason
        : undefined;
    const watch = () => {
      if (timer !== undefined || refusal() === undefined) return;
      timer = timeoutManager.setTimeout(() => {
        const still = refusal();
        if (still === undefined) return;
        stop();
        /*
         * Still on screen, the answer keeps its share of the read until the read is answered or its
         * screen leaves: the read is cancelled when the last share goes (askDeployment), and every
         * answer failing busy at once left none, so it was never asked again and nothing filled in.
         */
        const hold = new QueryObserver(client, { ...options, enabled: false });
        const release = hold.subscribe(() => {});
        const answer = cache.find({ queryKey: asker.queryKey, exact: true });
        const offAnswer = cache.subscribe((event) => {
          if (
            answer !== undefined &&
            event.query === answer &&
            (event.type === "removed" || answer.getObserversCount() === 0)
          )
            done();
        });
        const done = () => {
          release();
          offAnswer();
        };
        reject(still);
        // The answer fills in as soon as the read is answered, asked again at once.
        void read.then(() => {
          done();
          return client.refetchQueries(
            { queryKey: asker.queryKey, exact: true, type: "active" },
            { cancelRefetch: false },
          );
        }, done);
      }, QUIET_WHILE_BUSY_MS);
    };
    const unsubscribe = cache.subscribe((event) => {
      if (event.query === query) watch();
    });
    const stop = () => {
      unsubscribe();
      if (timer !== undefined) timeoutManager.clearTimeout(timer);
    };
    read.then(
      (deployment) => {
        stop();
        resolve(deployment);
      },
      (error: unknown) => {
        stop();
        reject(error);
      },
    );
    watch();
  });
}

/** An app as `compatibility` reads it: its kind, its release, and the API versions it speaks. */
export type CompatibleApp = {
  kind: ClientKind;
  version: string;
  speaks?: readonly string[];
};

/** This app: the web app, the release it was built from, speaking this release's API versions. */
export const THIS_APP: CompatibleApp = { kind: "web", version: RELEASE };

export const deploymentKeys = {
  all: ["deployment"] as const,
  /** The one read of the server's `deployment` every answer below is taken from. */
  read: (organizationId: string | undefined) =>
    ["deployment", "read", organizationId ?? null] as const,
  /** Every read of the deployment, in any organization. */
  reads: () => ["deployment", "read"] as const,
  capabilities: () => ["deployment", "capabilities"] as const,
  attachmentLimits: () => ["deployment", "attachment-limits"] as const,
  sharedConversations: (organizationId: string | undefined) =>
    ["deployment", "shared-conversations", organizationId ?? null] as const,
  botAdmin: (organizationId: string | undefined) =>
    ["deployment", "bot-admin", organizationId ?? null] as const,
  redesign: (organizationId: string | undefined) =>
    ["deployment", "redesign", organizationId ?? null] as const,
  sharedConversationAttachments: () =>
    ["deployment", "shared-conversation-attachments"] as const,
  personalOrder: (organizationId: string | undefined) =>
    ["deployment", "personal-order", organizationId ?? null] as const,
  subthreadList: (organizationId: string | undefined) =>
    ["deployment", "subthread-list", organizationId ?? null] as const,
  desktopSignIns: () => ["deployment", "desktop-sign-ins"] as const,
  servedPage: () => ["deployment", "served-page"] as const,
  compatibility: (app: CompatibleApp) =>
    [
      "deployment",
      "compatibility",
      { kind: app.kind, version: app.version, speaks: app.speaks ?? null },
    ] as const,
};

/**
 * Whether this app and the OpenBot it talks to can work together, as that OpenBot's `deployment`
 * says: the API versions it serves and the oldest release of each app it serves
 * (`compatibility` in shared/client-version.ts, which every OpenBot app decides by).
 *
 * `deployment` is the one read an OpenBot never refuses for the app's version, so this is how a page
 * finds out before anything else fails. Read again every so often and when the tab is looked at
 * again, like the attachment limits, because the OpenBot can be upgraded while the tab stays open.
 * Not answered (an OpenBot from before the v2 API, or one that failed to answer) is not a verdict:
 * the screens say their own failures as they always did.
 *
 * `app` is this app; a test names another to see the other verdicts drawn.
 */
export function deploymentCompatibilityQueryOptions(
  app: CompatibleApp = THIS_APP,
) {
  return queryOptions({
    queryKey: deploymentKeys.compatibility(app),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    // The shared read retries, once for every answer (`askDeployment`).
    retry: false,
    queryFn: async (context): Promise<Compatibility> =>
      compatibility(
        await askDeployment(
          context,
          "Couldn't load which apps OpenBot serves.",
        ),
        app,
      ),
  });
}

/** How often an open page asks which build its OpenBot serves, while it is shown. */
export const SERVED_PAGE_CHECK_MS = 5 * 60_000;

/**
 * The build the OpenBot serves now, by the entry script its `index.html` names (`askServedBuild`),
 * or null when that couldn't be read (no answer, or an answer that isn't the app's page). Compared with the build this page loaded (`thisBuild`), it says
 * whether loading the page again would bring a newer one: the new-version bar.
 *
 * The page's own `/`, which the server sends with `no-cache` and which answers anybody, so it is the
 * same question a reload asks, on every OpenBot and in OpenBot Desktop's window alike. The answer
 * names no version: two builds of one release differ too, and a page loads the one it is served.
 *
 * Read when the page is looked at again, at most once a minute, and every five minutes while it is
 * shown, never while it is hidden: one small page, no-store. Only where this page itself loaded from
 * a built script, so a page that was not (a test's, an embed's) asks nothing.
 */
export function servedPageQueryOptions() {
  return queryOptions({
    queryKey: deploymentKeys.servedPage(),
    // signal not taken: one small page that never fails (`askServedBuild` answers null instead).
    queryFn: async () => (await askServedBuild())?.build ?? null,
    enabled: typeof document !== "undefined" && thisBuild() !== null,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    refetchInterval: SERVED_PAGE_CHECK_MS,
    refetchIntervalInBackground: false,
    retry: false,
  });
}

/**
 * Whether the server offers shared conversations to the person signed in (`sharedConversations` on
 * getDeployment): several people and Bots in one conversation.
 *
 * NOT ON {@link deploymentCapabilitiesQueryOptions}, BECAUSE IT IS THE PERSON'S, NOT THE SERVER'S.
 * The server offers it to named people only, and an admin can switch it off for the organization
 * while the tab stays open; the capabilities are read once, before sign-in too. So this is its own
 * read, keyed by the organization, stale after a minute, read again when the tab is looked at again
 * and after the server refuses a shared conversation's operation as not offered. Absent is no: an
 * older server, or a person not offered it, gets today's app and nothing new.
 */
export function sharedConversationsQueryOptions() {
  const organization = currentOrganizationId();
  return queryOptions({
    queryKey: deploymentKeys.sharedConversations(organization),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    enabled: organization !== undefined,
    retry: false,
    queryFn: async (context): Promise<SharedConversationsOffer> => {
      const deployment = await askDeployment(
        context,
        "Couldn't load what OpenBot offers you.",
      );
      const offered = deployment.sharedConversations === true;
      return {
        offered,
        // An older server doesn't say, and offered them wherever it offered any: as it did then.
        start:
          offered && (deployment.sharedConversationsStart ?? true) === true,
      };
    },
  });
}

/** What the server offers this person of shared conversations (getDeployment). */
export type SharedConversationsOffer = {
  /** `sharedConversations`: draw the shared conversations they're in. */
  offered: boolean;
  /**
   * `sharedConversationsStart`: they can start one or add somebody. False in an organization of one,
   * which has nobody to add, until a second person joins.
   */
  start: boolean;
};

/**
 * Whether to draw anything of shared conversations: true only once the server has said it offers
 * them to this person. False while the answer is on its way, and wherever it says no.
 */
export function useSharedConversations(): boolean {
  return (
    useQuery({
      ...sharedConversationsQueryOptions(),
      select: (offer) => offer.offered,
    }).data === true
  );
}

/**
 * Whether to offer a way to start a shared conversation or add somebody to one (Add people, Add
 * someone, Start a group): the one gate every such entry asks. False in an organization with nobody
 * else in it, while the answer is on its way, and wherever shared conversations aren't offered.
 */
export function useSharedConversationsStart(): boolean {
  return (
    useQuery({
      ...sharedConversationsQueryOptions(),
      select: (offer) => offer.start,
    }).data === true
  );
}

/**
 * Whether the server offers Bot Admin to the person signed in (`botAdmin` on getDeployment): roles
 * on a Bot, its Sharing tab and the Bot access API. Its own read for the reason shared conversations
 * have one: it is the organization's, offered to named organizations only, and can be switched off
 * while the tab stays open. Absent is no.
 */
export function botAdminQueryOptions() {
  const organization = currentOrganizationId();
  return queryOptions({
    queryKey: deploymentKeys.botAdmin(organization),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    enabled: organization !== undefined,
    retry: false,
    queryFn: async (context): Promise<boolean> =>
      (await askDeployment(context, "Couldn't load what OpenBot offers you."))
        .botAdmin === true,
  });
}

/**
 * Whether the server offers the new design to the person signed in (`redesign` on getDeployment):
 * Bot finishes, the glass message box and the screens built on them. Its own read for the reason Bot
 * Admin has one: it is the organization's, offered to named organizations first, and can be turned
 * off while the tab stays open. Absent is no: an older server, or a person not offered it, keeps
 * today's design.
 *
 * STARTS FROM THE ANSWER THIS BROWSER KEPT for the person in this organization
 * (lib/deployment/remembered-design.ts), as stale, so it is drawn at once and read again from the
 * server behind it, as a feature switch service starts from its cached flags. The server's answer
 * always wins, and is kept for the next visit.
 */
export function redesignQueryOptions() {
  const organization = currentOrganizationId();
  return queryOptions({
    queryKey: deploymentKeys.redesign(organization),
    staleTime: 60_000,
    // The signed-in gate waits on it, so it is kept while the page is open (route-data.ts).
    gcTime: KEPT_WHILE_OPEN,
    refetchOnWindowFocus: true,
    enabled: organization !== undefined,
    initialData: () =>
      organization === undefined ? undefined : rememberedDesign(organization),
    // Kept from an earlier visit: read again from the server as soon as anything asks.
    initialDataUpdatedAt: 0,
    retry: false,
    queryFn: async (context): Promise<boolean> => {
      const offered =
        (await askDeployment(context, "Couldn't load what OpenBot offers you."))
          .redesign === true;
      if (organization !== undefined) rememberDesign(organization, offered);
      designAnswered();
      return offered;
    },
  });
}

/**
 * Whether to draw the new design: true only once the server has said it offers it to this person.
 * False while the answer is on its way, and wherever it says no, so today's design never flickers
 * away for somebody not offered the new one.
 *
 * Drawn with no query client around it (a component's test, an embed's part), it asks nothing and
 * says no, as a server that never answered would: the switch is off by default, so every component
 * that branches on it can be drawn on its own, as `usePublicAppAddress` can.
 *
 * The frame itself never draws on "on its way" (`useRedesignAnswer`), and the signed-in gate waits
 * for the answer (routes/_authed.tsx), so a page is never drawn in one design and then the other.
 */
export function useRedesign(): boolean {
  return useRedesignAnswer() === true;
}

/**
 * THE SERVER'S ANSWER ON THE NEW DESIGN, OR UNDEFINED WHILE IT ISN'T IN YET. For a page that goes
 * somewhere else in one design (a page only the new design has, sent to its place in today's): it
 * decides where to go on this, never on `useRedesign` or `useRedesignDrawn`, which both say "no"
 * while the answer is on its way, so a page opened from a link or a reload sent itself away before
 * the answer came. Undefined until the server answers (or while this browser has an answer kept for
 * the person, that one), so the page waits (draws nothing) rather than leave. A read that failed is
 * not known either, never no: the frame around the page says OpenBot isn't answering and asks again
 * (`useFrameDesign`), so no page waits for ever. None to make (no organization, no query client) is
 * no, as `useRedesign` has it. The signed-in gate reads it before the first page draws
 * (routes/_authed.tsx), so a page under it has the answer from its first draw.
 *
 * THE FRAME WAITS FOR IT TOO (routes/_authed/_app.tsx), for an answer asked after the gate (another
 * organization's). Drawn in today's frame while it was on its way and then in the new design's,
 * a page was built twice: found by the whole-flows browser test (flows-errors-browser.test.tsx),
 * New Bot's typed name was gone, a press landed on the leaving frame's layer, and parts drawn in
 * both designs asked for the new frame's side panel outside it ("useSidePanel is used inside the
 * new design's frame only." in WebKit on staging). Feature switches are read the way LaunchDarkly
 * (`useInitializationStatus`) and Statsig (`loadingComponent`) read theirs: nothing that depends
 * on the answer is drawn before it.
 */
export function useRedesignAnswer(): boolean | undefined {
  const { design } = useDesignReads();
  return design === "waiting" || design === "failed" ? undefined : design;
}

/**
 * WHICH DESIGN A WHOLE FRAME IS DRAWN IN: `_app`'s, Admin's and Settings' (their routes). As
 * `useRedesignAnswer`, undefined while the answer is on its way (draw neither design's frame,
 * `AppFrameSkeleton`); and where the read failed with no answer kept, it throws
 * `DesignUnknownError`, so the route's error page says OpenBot isn't answering and asks again by
 * itself, never today's frame in its place. SEEN IN REAL USE, 1 JAN 2027: the deployment
 * read answered 503, and Admin was drawn whole in today's design and stayed so.
 */
export function useFrameDesign(): boolean | undefined {
  const { design, error, failedAt } = useDesignReads();
  if (design === "failed") throw new DesignUnknownError(error, failedAt);
  return design === "waiting" ? undefined : design;
}

/**
 * The design, by the one rule (`designOf`, lib/deployment/design-unknown.ts): the server's answer;
 * else the one this browser kept (lib/deployment/remembered-design.ts: before the organization is
 * known, the last one kept, for the frame's placeholder while the signed-in check runs); else waiting,
 * or failed. Nothing to ask (no organization, no query client) is no.
 */
function useDesignReads(): {
  design: boolean | "waiting" | "failed";
  error: unknown;
  failedAt: number;
} {
  const client = useContext(QueryClientContext);
  const options = redesignQueryOptions();
  const query = useQuery(
    { ...options, enabled: client !== undefined && options.enabled },
    client ?? NO_CLIENT,
  );
  const design = designOf({
    answer: query.data,
    kept:
      client === undefined
        ? undefined
        : rememberedDesign(currentOrganizationId()),
    asked: client !== undefined && options.enabled === true,
    failed: query.status === "error" && query.fetchStatus === "idle",
  });
  return { design, error: query.error, failedAt: query.errorUpdatedAt };
}

/**
 * WHICH DESIGN A PLACEHOLDER IS DRAWN IN, BEFORE ANY PAGE IS: the server's answer when it is in, else
 * the one this browser kept for the person (lib/deployment/remembered-design.ts; before the signed-in
 * check knows who this is, the last one kept), else undefined: draw neither design's frame.
 *
 * Unlike `useRedesignAnswer`, not knowing is never "today's design". SEEN IN REAL USE, 1 JAN
 * 2027, with every answer held for 5 s: a returning person in the new design saw today's frame's
 * placeholder (its Conversations panel, square strip tiles, avatar rows) for the whole wait, because
 * the placeholder drew today's frame whenever the answer wasn't a yes.
 */
export function useDesignToDraw(): boolean | undefined {
  const client = useContext(QueryClientContext);
  const options = redesignQueryOptions();
  const query = useQuery(
    { ...options, enabled: client !== undefined && options.enabled },
    client ?? NO_CLIENT,
  );
  if (query.data !== undefined) return query.data;
  // The browser's own storage: read with no query client around too, as the placeholder may be.
  return rememberedDesign(currentOrganizationId());
}

/** For a component drawn with no query client around it: it asks nothing. */
const NO_CLIENT = new QueryClient();

/**
 * Whether a person's message in a shared conversation carries files (`sharedConversationAttachments`
 * on getDeployment): sendConversationMessage takes `attachmentIds` there. The server's, not the
 * person's, and it changes when the server is upgraded, so it is read again as the attachment limits
 * are. Absent is no: an older server sends such a message as its text alone and refuses the ids.
 */
export function sharedConversationAttachmentsQueryOptions() {
  return queryOptions({
    queryKey: deploymentKeys.sharedConversationAttachments(),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    retry: false,
    queryFn: async (context): Promise<boolean> =>
      (await askDeployment(context, "Couldn't load what OpenBot offers you."))
        .sharedConversationAttachments === true,
  });
}

/** Whether a shared conversation takes a person's files: true only once the server has said so. */
export function useSharedConversationAttachments(): boolean {
  return useQuery(sharedConversationAttachmentsQueryOptions()).data === true;
}

/**
 * Whether the server keeps each person's own order (`personalOrder` on getDeployment): their Bot
 * order and groups, the order of their pins, archive, and the driver filter. Absent is no: the
 * sidebar keeps today's order and offers none of those.
 */
export function personalOrderQueryOptions() {
  const organization = currentOrganizationId();
  return queryOptions({
    queryKey: deploymentKeys.personalOrder(organization),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    enabled: organization !== undefined,
    retry: false,
    queryFn: async (context): Promise<boolean> =>
      (await askDeployment(context, "Couldn't load what OpenBot offers you."))
        .personalOrder === true,
  });
}

export function usePersonalOrder(): boolean {
  return useQuery(personalOrderQueryOptions()).data === true;
}

/**
 * Whether the server lists the new design's subthreads itself (`subthreadList` on getDeployment):
 * every Bot's, or one Bot's, with the subthreads of main chats and the work Bots handed out, and how
 * many each driver holds on the first page (listConversations `subthreads`, `driverCounts`). Absent
 * is no: Home builds its list from the conversation list, as before.
 */
export function subthreadListQueryOptions() {
  const organization = currentOrganizationId();
  return queryOptions({
    queryKey: deploymentKeys.subthreadList(organization),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    enabled: organization !== undefined,
    retry: false,
    queryFn: async (context): Promise<boolean> =>
      (await askDeployment(context, "Couldn't load what OpenBot offers you."))
        .subthreadList === true,
  });
}

/**
 * How large an attached file may be, as this server says, read again every so often.
 *
 * NOT ON {@link deploymentCapabilitiesQueryOptions}, BECAUSE THESE CAN CHANGE WHILE THE SERVER RUNS.
 * Everything there is fixed until the process restarts, so it is read once. These are not: a server
 * can start taking larger files once the whole deployment has been upgraded, with no restart of the
 * one this tab talks to. Read once, a tab left open across that would refuse a file the server now
 * takes, naming a limit that is no longer true. So they are their own query, stale after a minute,
 * read again when the tab is looked at again, and after any upload is refused.
 *
 * Absent reads as today's 8MB and 1MB (`attachmentLimitsFrom`): an older server publishes nothing
 * and takes exactly those, so assuming more would pass files it then refuses.
 *
 * And whether a Bot reads the whole of a large text file (`attachmentsReadWhole`), read with them
 * because it too changes when the server is upgraded. Absent is no: an older server hands a Bot the
 * first 120,000 characters and nothing more, and the composer keeps warning that a file may be cut.
 */
export function attachmentLimitsQueryOptions() {
  return queryOptions({
    queryKey: deploymentKeys.attachmentLimits(),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    retry: false,
    queryFn: async (context): Promise<AttachmentReading> => {
      const body = await askDeployment(
        context,
        "Couldn't load how large a file may be.",
      );
      return {
        limits: attachmentLimitsFrom(body.attachmentLimits),
        readsWhole: body.attachmentsReadWhole === true,
        inParts: body.attachmentUploadsInParts === true,
      };
    },
  });
}

/**
 * The model providers whose sign-in OpenBot Desktop runs and this server then serves
 * (`desktopSignIns`). A sign-in Desktop runs is offered only where the server names it here: Desktop
 * can be newer than the OpenBot it started, and signing a person in to a provider that OpenBot does
 * not serve would end in every model call refused.
 *
 * Read again every so often, like the attachment limits, because the OpenBot can be upgraded while
 * the page stays open. A server that doesn't say, or couldn't be read, names none.
 */
export function desktopSignInsQueryOptions() {
  return queryOptions({
    queryKey: deploymentKeys.desktopSignIns(),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    retry: false,
    queryFn: async (context): Promise<readonly string[]> => {
      const body = await askDeployment(
        context,
        "Couldn't load which sign-ins OpenBot serves.",
      );
      return body.desktopSignIns ?? [];
    },
  });
}

/** What a server says about attached files: how large each may be, and how much of one a Bot reads. */
export type AttachmentReading = {
  limits: AttachmentLimits;
  /** Whether a Bot can read the whole of a text file past the part it is first shown. */
  readsWhole: boolean;
  /**
   * Whether a large file can be sent in parts (`attachmentUploadsInParts`), so a slow connection can
   * still attach it. Read with the limits because it too changes when the server is upgraded, and
   * asked when a file is sent (`uploadAttachment` in lib/channels/upload.ts), never from what a
   * screen drew before the answer came. Absent is no: an older server takes each file in one request.
   */
  inParts?: boolean;
};

/** The limits a composer screens a pick against, and how it asks for them again. */
export type ComposerAttachmentLimits = AttachmentReading & {
  /** Read the limits again, as after a refusal: the refusal may be the first sign they changed. */
  refresh: () => void;
  /**
   * True while the deployment answer is still on its way, so `limits` are only the defaults standing
   * in for it: a pick is then screened once the answer is in (`attachmentLimitsNow`), never against
   * these. Absent is false: limits given outright are the ones to screen with.
   */
  pending?: boolean;
};

/**
 * {@link attachmentLimitsQueryOptions} for a screen with a composer: the server's limits, and the
 * defaults while they load or when they could not be read. The defaults are the safe side, the
 * smallest any server takes, for drawing; a pick made while they load waits for the answer
 * (`pending`).
 */
export function useAttachmentLimits(): ComposerAttachmentLimits {
  const query = useQuery(attachmentLimitsQueryOptions());
  const { refetch } = query;
  const pending = !readSettled(query);
  return useMemo(
    () => ({
      limits: query.data?.limits ?? DEFAULT_ATTACHMENT_LIMITS,
      readsWhole: query.data?.readsWhole ?? false,
      refresh: () => void refetch(),
      pending,
    }),
    [query.data, pending, refetch],
  );
}

/** The origin of an address the server names: undefined for one it can't read. */
function webOriginOf(address: unknown): string | undefined {
  if (typeof address !== "string") return undefined;
  try {
    const url = new URL(address);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.origin
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The server's `notSetUp`, read tolerantly: ids kept as strings (an id this app doesn't know is a
 * feature it doesn't offer), and anything but `openbot` read as `admin`. Left out where the server
 * doesn't say, so every gate reads its feature where it did before.
 */
function notSetUpOf(
  value: Deployment["notSetUp"],
): Pick<DeploymentCapabilities, "notSetUp"> {
  if (!value || !Array.isArray(value.features)) return {};
  return {
    notSetUp: {
      features: value.features.filter(
        (feature): feature is string => typeof feature === "string",
      ),
      setUpBy: value.setUpBy === "openbot" ? "openbot" : "admin",
    },
  };
}

/** The artifacts host's and the web app's origins, where the server names them. */
function originsOf(body: Pick<Deployment, "artifactsUrl" | "appUrl">): {
  artifactsOrigin?: string;
  appOrigin?: string;
} {
  const artifactsOrigin = webOriginOf(body.artifactsUrl);
  const appOrigin = webOriginOf(body.appUrl);
  return {
    ...(artifactsOrigin ? { artifactsOrigin } : {}),
    ...(appOrigin ? { appOrigin } : {}),
  };
}

/**
 * What this deployment can do.
 *
 * From the server rather than from the build, like the sign-in options beside it: the container image
 * is built once and knows nothing about the deployment that will run it, so a capability compiled
 * into the bundle can only ever describe the build machine.
 *
 * Absent fields read as off. A server too old to answer, or one that failed to, is a server this app
 * should not assume a capability of — and for generated interfaces the fail-closed direction is the
 * safe one, because claiming it wrongly is what makes a Bot generate something nothing renders.
 */
export function deploymentCapabilitiesQueryOptions() {
  return queryOptions({
    queryKey: deploymentKeys.capabilities(),
    // Configuration, not data. It cannot change without the process restarting.
    staleTime: Number.POSITIVE_INFINITY,
    // The gate decides on it at every move, so it is never dropped and asked for again (route-data.ts).
    gcTime: KEPT_WHILE_OPEN,
    retry: false,
    queryFn: async (context): Promise<DeploymentCapabilities> => {
      const body = await askDeployment(
        context,
        "Couldn't load what OpenBot can do.",
      );
      const dataChanged = Array.isArray(body.dataChanged)
        ? body.dataChanged.filter(
            (kind): kind is string => typeof kind === "string",
          )
        : [];
      // What the hint-fed lists poll for: only the kinds this server does not send.
      noteKindsSent(dataChanged);
      return {
        dataChanged,
        generativeUi: body.generativeUi === true,
        selfHostBanner: body.selfHostBanner === true,
        openbotUpdates: body.openbotUpdates === true,
        licenceStatus: body.licenceStatus === true,
        usagePixel: body.usagePixel === true,
        ...notSetUpOf(body.notSetUp),
        localEvaluation: body.localEvaluation === true,
        edition: body.edition === "personal" ? "personal" : "team",
        transcription: body.transcription === true,
        voice: body.voice === true,
        builtInBots: body.builtInBots === true,
        isolatedBots: body.isolatedBots === true,
        // The other way round from the rest: a server that doesn't say reads as having computers.
        botComputers: body.botComputers !== false,
        botBrowserSignIns:
          body.botComputers !== false && body.botBrowserSignIns === true,
        botBrowserLogs:
          body.botComputers !== false && body.botBrowserLogs === true,
        signInBackToForm: body.signInBackToForm === true,
        hostedSignIn: body.hostedSignIn === true,
        computerStepsByReference: body.computerStepsByReference === true,
        runPartsByReference: body.runPartsByReference === true,
        runStateByReference: body.runStateByReference === true,
        runHistoryByReference:
          body.runPartsByReference === true &&
          body.runHistoryByReference === true,
        firstRunInCreate: body.firstRunInCreate === true,
        firstRunWithPicks:
          body.firstRunInCreate === true && body.firstRunWithPicks === true,
        managedWindowsComputers: body.managedWindowsComputers === true,
        windowsComputerSelfService: body.windowsComputerSelfService === true,
        windowConnections: body.windowConnections === true,
        hostTokenApps: body.hostTokenApps === true,
        midTurnMessages: body.midTurnMessages === true,
        taskRedirect: body.taskRedirect === true,
        eventWakeUps: body.eventWakeUps === true,
        itemConversations: body.itemConversations === true,
        mainConversations: body.mainConversations === true,
        listFilters: body.listFilters === true,
        artifactsFromDrawings: body.artifactsFromDrawings === true,
        fileSearch: body.fileSearch === true,
        auditSearch: body.auditSearch === true,
        auditFacets: body.auditFacets === true,
        tokenUsage: body.tokenUsage === true,
        organizationInstructions: body.organizationInstructions === true,
        // Like botComputers: a server that doesn't say takes reports.
        bugReports: body.bugReports !== false,
        conversationBotChange: body.conversationBotChange === true,
        listEntryChanges: body.listEntryChanges === true,
        partialBotChanges: body.partialBotChanges === true,
        partialSkillChanges: body.partialSkillChanges === true,
        triggerSamples: body.triggerSamples === true,
        skillsReachEveryBot: body.skillsReachEveryBot === true,
        partialAppChanges: body.partialAppChanges === true,
        replaceAppVisibility: body.replaceAppVisibility === true,
        partialNetworkPolicyChanges: body.partialNetworkPolicyChanges === true,
        partialWindowsAllowlistChanges:
          body.partialWindowsAllowlistChanges === true,
        partialComponentDraftChanges:
          body.partialComponentDraftChanges === true,
        conversationSearchWords: body.conversationSearchWords === true,
        conversationActivityMessageId:
          body.conversationActivityMessageId === true,
        subthreadList: body.subthreadList === true,
        subthreadSearch: body.subthreadSearch === true,
        conversationFiles: body.conversationFiles === true,
        appsLockDownPreview: body.appsLockDownPreview === true,
        appsNarrowingPreview: body.appsNarrowingPreview === true,
        appsNarrowingPreviewAllChanges:
          body.appsNarrowingPreviewAllChanges === true,
        skillsNarrowingPreview: body.skillsNarrowingPreview === true,
        appsNarrowingPreviewFirstTeams:
          body.appsNarrowingPreviewFirstTeams === true,
        goalEventSources: Array.isArray(body.goalEventSources)
          ? body.goalEventSources.filter(
              (source): source is string => typeof source === "string",
            )
          : GOAL_EVENT_SOURCES_BEFORE,
        ...originsOf(body),
      };
    },
  });
}

/**
 * Asks OpenBot the cheapest thing it answers, to find out whether it answers at all. A verdict about
 * this moment, so no cache key: the answer reaches `lib/desktop/reachability.ts` through the client
 * like every other, and that is what the connection line reads.
 */
export async function askWhetherOpenBotAnswers(): Promise<void> {
  // Where the deployment is answered for this person, so the question is never refused as "not found".
  await readDeployment({ fallback: "Couldn't reach OpenBot." }).catch(
    () => undefined,
  );
}

/**
 * Whether this deployment offers memory: what a person's Bots remember about them, and the apps a
 * Bot learns it from. Every memory screen, row and link reads this.
 *
 * NOT IN THE PERSONAL EDITION. OpenBot Desktop runs a local Intelligence whose licence leaves memory
 * out, so the personal edition has no memory to show. Read from the edition, not from Intelligence's
 * entitlement: the server's entitlement read only chooses where memory is kept (Intelligence, or
 * OpenBot's own tables when Intelligence is unlicensed or unreachable), and it changes from one
 * minute to the next while Intelligence starts. A screen gated on it would come and go, and a team
 * deployment that keeps memory in its own tables would lose screens that work.
 *
 * An edition that could not be read is the team edition, as everywhere else.
 */
export function offersMemory(
  capabilities: Pick<DeploymentCapabilities, "edition"> | undefined,
): boolean {
  return capabilities?.edition !== "personal";
}

/**
 * {@link offersMemory} for a component. False until the edition is known, so the personal edition
 * never draws a memory row for a moment or asks the server for memory it doesn't have.
 */
export function useOffersMemory(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  return readSettled(capabilities) && offersMemory(capabilities.data);
}

/**
 * Whether this OpenBot has no computers for Bots: true only once the server has said so.
 *
 * `undefined` while the answer is on its way. A screen about a computer waits for it before it asks
 * the server about one, because where there are none every such call is refused, and the refusal
 * would be on screen as a failure before the reason was known. An answer that could not be read is
 * false: the screen behaves as it does where there are computers, and never says "no computers"
 * about an OpenBot that may have them.
 */
export function useNoBotComputers(): boolean | undefined {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  if (!readSettled(capabilities)) return undefined;
  return capabilities.data?.botComputers === false;
}

/**
 * Whether this OpenBot lists the sites a person signed a Bot's browser in to: true only once the
 * server has said so, so an older server is never asked for a list it doesn't have.
 */
export function useOffersBotBrowserSignIns(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  return capabilities.data?.botBrowserSignIns === true;
}

/**
 * Whether this OpenBot keeps a Bot's browser's console and network log, so its bar offers Developer
 * tools: true only once the server has said so, so an older server is never asked for a log it
 * doesn't have.
 */
export function useOffersBotBrowserLogs(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  return capabilities.data?.botBrowserLogs === true;
}

/**
 * Whether a take-over of a sign-in can go back to the private form: true only once the server has
 * said so, so an older server is never asked for a step it doesn't have.
 */
export function useOffersSignInBackToForm(enabled = true): boolean {
  const capabilities = useQuery({
    ...deploymentCapabilitiesQueryOptions(),
    enabled,
  });
  return capabilities.data?.signInBackToForm === true;
}

/**
 * Whether this OpenBot keeps the Windows computers it makes for people: true only once the server
 * has said so. False while the answer is on its way, and from a server that doesn't say, so a screen
 * asks for the list only where there is one.
 */
export function useManagesWindowsComputers(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  return capabilities.data?.managedWindowsComputers === true;
}

/** Whether an organization here may let people make their own Windows computer: false until the server says so. */
export function useOffersWindowsSelfService(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  return capabilities.data?.windowsComputerSelfService === true;
}

/**
 * Whether to offer Report a bug: false only once the server has said bug reporting is off. While the
 * answer is on its way, or when it couldn't be read, it is offered: a failed page is where a report
 * matters most, and the server refuses one itself where reporting is off.
 *
 * `client` for a screen drawn above wherever the client is provided, as the failed-route screen is.
 * `ask: false` reads only the answer the app already holds, asking the server nothing: a failed
 * page sends its one error report and nothing else.
 */
export function useOffersBugReports(
  client?: QueryClient,
  { ask = true }: { ask?: boolean } = {},
): boolean {
  const capabilities = useQuery(
    { ...deploymentCapabilitiesQueryOptions(), enabled: ask },
    client,
  );
  return capabilities.data?.bugReports !== false;
}

/**
 * Whether a goal's trigger offers Run sample: true only once the server has said it serves
 * `runGoalTriggerSample`, so an older server is never asked for one.
 */
export function useOffersTriggerSamples(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  return capabilities.data?.triggerSamples === true;
}

/**
 * The event sources this OpenBot matches to a goal's subscriptions (`goalEventSources`). Undefined
 * while the answer is on its way, so nothing is offered, or called broken, before it is known.
 */
export function useGoalEventSources(): readonly string[] | undefined {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  if (capabilities.isError) return GOAL_EVENT_SOURCES_BEFORE;
  return capabilities.data
    ? (capabilities.data.goalEventSources ?? GOAL_EVENT_SOURCES_BEFORE)
    : undefined;
}

/**
 * Whether a conversation's Bot can be changed here: true only once the server has said so. False
 * while the answer is on its way and from a server that doesn't say, which refuses it.
 */
export function useChangesConversationBots(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  return capabilities.data?.conversationBotChange === true;
}

/**
 * Whether the Bots search also finds conversations by their own words: true only once the server
 * has said so. False while the answer is on its way and from a server that doesn't say, where the
 * Bots search finds Bots alone, as before.
 */
/**
 * Whether this OpenBot lists a conversation's files and links (`conversationFiles`): true only once
 * the server has said so, so an older server is never asked for a list it doesn't have.
 */
export function useOffersConversationFiles(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  return capabilities.data?.conversationFiles === true;
}

/**
 * Whether locking apps down here says first how many Bots lose which apps (`appsLockDownPreview`):
 * true once the server has said so, false from a server that doesn't, and `undefined` while the
 * answer is on its way, so the dialog never confirms before it knows whether a count is owed.
 */
export function useOffersAppsLockDownPreview(): boolean | undefined {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  if (!readSettled(capabilities)) return undefined;
  return capabilities.data?.appsLockDownPreview === true;
}

/**
 * Whether keeping an app to admins, taking teams off an app, or deleting a team says first how many
 * Bots lose which apps (`appsNarrowingPreview`): true once the server has said so, false from a
 * server that doesn't, and `undefined` while the answer is on its way. Whether a change asks is
 * `asksFirst` (components/plugins/bots-lose-access.tsx), never `=== true`: loading isn't "no".
 */
export function useOffersAppsNarrowingPreview(): boolean | undefined {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  if (!readSettled(capabilities)) return undefined;
  return capabilities.data?.appsNarrowingPreview === true;
}

/**
 * Whether turning Every Bot off, or making a server just yours, says first how many Bots lose it
 * (`appsNarrowingPreviewAllChanges`): true once the server has said so, false from a server that
 * doesn't, and `undefined` while the answer is on its way. Whether a change asks is `asksFirst`
 * (components/plugins/bots-lose-access.tsx), never `=== true`: loading isn't "no".
 */
export function useOffersAppsNarrowingPreviewAllChanges(): boolean | undefined {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  if (!readSettled(capabilities)) return undefined;
  return capabilities.data?.appsNarrowingPreviewAllChanges === true;
}

/**
 * Whether taking teams off a skill says first how many Bots lose it (`skillsNarrowingPreview`): true
 * once the server has said so, false from a server that doesn't, and `undefined` while the answer is
 * on its way.
 */
export function useOffersSkillsNarrowingPreview(): boolean | undefined {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  if (!readSettled(capabilities)) return undefined;
  return capabilities.data?.skillsNarrowingPreview === true;
}

/**
 * Whether giving a connector its first teams says first how many Bots lose it
 * (`appsNarrowingPreviewFirstTeams`): true once the server has said so, false from a server that
 * doesn't, and `undefined` while the answer is on its way.
 */
export function useOffersAppsNarrowingPreviewFirstTeams(): boolean | undefined {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  if (!readSettled(capabilities)) return undefined;
  return capabilities.data?.appsNarrowingPreviewFirstTeams === true;
}

export function useConversationSearchWords(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  return capabilities.data?.conversationSearchWords === true;
}

/**
 * Whether a message typed while a Bot works is handed to it for its next step: true only once the
 * server has said so. Until then, and from a server that doesn't, it waits for the turn to end.
 */
export function useMidTurnMessages(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  return capabilities.data?.midTurnMessages === true;
}

/**
 * Whether a working task can be told more from its work item here (redirectTask): true only once the
 * server has said so, so an older server is never offered a Redirect it can't take.
 */
export function useTaskRedirect(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  return capabilities.data?.taskRedirect === true;
}

/**
 * Whether app events can wake a Bot's proactive check here: true only once the server has said so,
 * so an older server is never asked for wake-ups it doesn't have.
 */
export function useEventWakeUps(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  return capabilities.data?.eventWakeUps === true;
}

/**
 * Whether something a Bot found opens on its own page here: true only once the server has said so,
 * so an older server is never sent a reply it doesn't take.
 */
export function useItemConversations(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  return capabilities.data?.itemConversations === true;
}

/**
 * Whether a Bot opens on the person's main chat with it, with subthreads, in the redesigned app:
 * both the redesign switch and a server that keeps main chats. False while either answer is on its
 * way, so nothing changes until both have said yes.
 */
export function useMainChats(): boolean {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  return useRedesign() && capabilities.data?.mainConversations === true;
}

/** {@link offersMemory} for a route guard, which has the query client and no component. */
export async function deploymentOffersMemory(
  queryClient: QueryClient,
): Promise<boolean> {
  return offersMemory(
    await queryClient
      .ensureQueryData(deploymentCapabilitiesQueryOptions())
      .catch(() => undefined),
  );
}
