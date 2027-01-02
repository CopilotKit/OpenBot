import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { resolve } from "node:path";
import { type Hit, OpenWrites, openWrites } from "../scripts/open-writes-scan";

// It reads every file of the web app, OpenBot Mobile and OpenBot Desktop's window (scripts/test-timeouts.ts).
setDefaultTimeout(30_000);

/**
 * OPENING A SCREEN NEVER DOES ANYTHING; A PRESS DOES (scripts/open-writes-scan.ts says what it reads
 * and how). Opening the Chief of Staff's page set it up and started its first look from an Effect,
 * and a test pinned that write as the page's behaviour: nothing held the class. This does, in the web
 * app, OpenBot Mobile and OpenBot Desktop's window. A GET asks for no change (RFC 9110, 9.2.1), and a
 * request a person's interaction causes goes in that interaction's handler, never in an Effect
 * (react.dev, "You Might Not Need an Effect").
 *
 * {@link EXPECTED} is every write that still runs as a screen opens, each with why. One found that
 * isn't listed fails, so a new one is either made a press or listed here with its reason, in review.
 * One listed that is no longer found fails too, so the list only shrinks.
 */

const ROOT = resolve(import.meta.dir, "..");

/** Benign: creates nothing a person sees, and starts nothing. */
const EVENT = "a product event: says the screen showed, and starts nothing";
const PRESENCE = "presence: says who has this open, while they have it open";
const READ_MARK = "a read mark: the person read what they opened";
/** The app's own error report (lib/error-reporting.tsx): a report for the troubleshooting logs. */
const ERROR_REPORT =
  "an error report for the troubleshooting logs: creates nothing, and starts nothing";
/** A handshake the protocol lands as a page. */
const HANDSHAKE =
  "a sign-in's own return lands on this page, which finishes it";
/** Continuing a press the person already made. */
const PRESSED = "carries on a press the person already made";
/** The person's own setting, or this computer. */
const WORKS_IN =
  "works in the organization the address is in: the person's own session, nothing made";
/** Connect, Reconnect or Add pressed on the screen before, carried in navigation state no link can set. */
const CONNECT_PRESSED = `${PRESSED}: Connect, Reconnect or Add on the screen before (lib/connections/connect-press.ts)`;

type Expected = [
  file: string,
  within: string,
  how: string,
  writes: string,
  why: string,
];

const EXPECTED: Expected[] = [
  // Web app.
  [
    "app/src/components/artifacts/presence/use-presence.ts",
    "usePresence",
    "useEffect",
    "joinArtifactPresence",
    PRESENCE,
  ],
  [
    "app/src/components/auth/app-opened.tsx",
    "AppOpenedReport",
    "useEffect",
    "recordAppOpen",
    EVENT,
  ],
  [
    "app/src/components/channels/channel-chat.tsx",
    "ChannelChat",
    "render",
    "answer.mutateAsync",
    `${PRESSED}: the messages they queued go when the turn ends`,
  ],
  [
    "app/src/components/channels/channel-chat.tsx",
    "ChannelChat",
    "render",
    "recordSignedOutAppError",
    `${ERROR_REPORT}: a message the app said wasn't sent, or one whose run stalled before it left (lib/channels/unsent-record.ts)`,
  ],
  [
    "app/src/components/channels/channel-chat.tsx",
    "ChannelChat",
    "useEffect",
    "recordSignedOutAppError",
    `${ERROR_REPORT}: a message an earlier page drew as sent and lost before it left (lib/channels/unsent-record.ts)`,
  ],
  [
    "app/src/components/channels/channel-chat.tsx",
    "ChannelChat",
    "render",
    "signalConversationBusy",
    "the working dot for a turn the person sent",
  ],
  [
    "app/src/components/channels/channel-chat.tsx",
    "ChannelChat",
    "render",
    "stopCarriedTurn",
    `${PRESSED}: Send now stops the turn for the message they queued`,
  ],
  [
    "app/src/components/channels/channel-chat.tsx",
    "ChannelChat",
    "useEffect",
    "signalConversationBusy",
    "the working dot for a turn already running, or the first message the person sent from the new-conversation screen",
  ],
  [
    "app/src/components/channels/composer/composer.tsx",
    "MessageBox",
    "useEffect",
    "deleteAttachment",
    `${PRESSED}: deletes an upload whose chip they removed`,
  ],
  [
    "app/src/components/channels/conversation-gone.tsx",
    "useConversationElsewhere",
    "queryFn",
    "workIn",
    WORKS_IN,
  ],
  [
    "app/src/components/channels/conversation-view.tsx",
    "ConversationView",
    "useEffect",
    "deleteAttachment",
    `${PRESSED}: a queued message's upload goes when the message is read or removed`,
  ],
  [
    "app/src/components/channels/conversation-view.tsx",
    "ConversationView",
    "useEffect",
    "withdrawMidTurnMessage",
    `${PRESSED}: takes back a message they queued, to send it as one`,
  ],
  [
    "app/src/components/channels/use-conversation-presence.ts",
    "useConversationPresence",
    "useEffect",
    "joinConversationPresence",
    PRESENCE,
  ],
  [
    "app/src/components/connector-cards/index.tsx",
    "AppCards",
    "useEffect",
    "recordSignedOutAppError",
    `${ERROR_REPORT}: an app's answer no card could read, by its keys alone, once per app and tool`,
  ],
  [
    "app/src/components/computer/bot-browser.tsx",
    "BotToolbar",
    "render",
    "narrateInBotBrowser",
    `${PRESSED}: narration while a recording they started runs`,
  ],
  [
    "app/src/components/delivery/web-push-keeper.tsx",
    "WebPushKeeper",
    "useEffect",
    "saveWebPushSubscription",
    "keeps notifications on this browser, which the person turned on",
  ],
  [
    "app/src/components/desktop/window-signed-in.tsx",
    "WindowSignedIn",
    "useEffect",
    "send",
    HANDSHAKE,
  ],
  [
    "app/src/components/licence/billing-check.tsx",
    "useBillingCheck",
    "useEffect",
    "refreshBillingMutationOptions.mutateAsync",
    "reads the plan again from billing; changes nothing the person sees",
  ],
  [
    "app/src/components/manage/plugin-page.tsx",
    "PluginPage",
    "useEffect",
    "connectSelf.mutate",
    CONNECT_PRESSED,
  ],
  [
    "app/src/components/manage/plugin-page.tsx",
    "PluginPage",
    "useEffect",
    "refresh.mutate",
    CONNECT_PRESSED,
  ],
  [
    "app/src/components/moves/moved-elsewhere-banner.tsx",
    "MovedElsewhereBanner",
    "useEffect",
    "moving.mutate",
    `${PRESSED}: the move they started goes on`,
  ],
  [
    "app/src/components/onboarding/ai-onboarding-step.tsx",
    "AiOnboardingStep",
    "render",
    "recordOnboardingEvent",
    EVENT,
  ],
  [
    "app/src/components/onboarding/ai-onboarding-step.tsx",
    "AiOnboardingStep",
    "useEffect",
    "recordOnboardingEvent",
    EVENT,
  ],
  [
    "app/src/components/onboarding/apps-step.tsx",
    "AppCard",
    "useEffect",
    "recordOnboardingEvent",
    EVENT,
  ],
  [
    "app/src/components/onboarding/apps-step.tsx",
    "AppsStep",
    "useEffect",
    "recordOnboardingEvent",
    EVENT,
  ],
  [
    "app/src/components/onboarding/business-step.tsx",
    "BusinessStep",
    "useEffect",
    "recordOnboardingEvent",
    EVENT,
  ],
  [
    "app/src/components/onboarding/preferences-step.tsx",
    "NotificationsSwitch",
    "useEffect",
    "recordOnboardingEvent",
    EVENT,
  ],
  [
    "app/src/components/onboarding/use-step-tracking.ts",
    "useStepTracking",
    "useEffect",
    "recordOnboardingEvent",
    EVENT,
  ],
  [
    "app/src/components/passwords/sign-in-form.tsx",
    "SignInForm",
    "useEffect",
    "lookAgain.mutate",
    "asks again whether a sign-in the person started has finished",
  ],
  [
    "app/src/components/plugins/app-access-action.tsx",
    "AdminAction",
    "useEffect",
    "approve.mutateAsync",
    `${PRESSED}: gives the app once their account is there`,
  ],
  [
    "app/src/components/plugins/app-access-action.tsx",
    "OwnerGiveAction",
    "useEffect",
    "give.mutate",
    `${PRESSED}: gives the app once their account is there`,
  ],
  [
    "app/src/components/plugins/brokered-account-row.tsx",
    "useBrokeredAccount",
    "useEffect",
    "confirmation.mutate",
    "asks the app's sign-in service whether the account is still connected, and keeps the answer",
  ],
  [
    "app/src/components/star-prompt/star-prompt.tsx",
    "StarPrompt",
    "useEffect",
    "recordNudgeEvent",
    EVENT,
  ],
  [
    "app/src/lib/channels/mark-read.ts",
    "useMarkOpenChannelRead",
    "useEffect",
    "markRead.mutate",
    READ_MARK,
  ],
  [
    "app/src/lib/copilot/gallery-tools.tsx",
    "GalleryTools",
    "useEffect",
    "announceComponents",
    "tells this OpenBot which components this app can draw; starts nothing",
  ],
  [
    "app/src/lib/error-reporting.tsx",
    "ReportedErrorComponent",
    "render",
    "recordSignedOutAppError",
    "reports the error the screen shows, for the troubleshooting logs",
  ],
  [
    "app/src/lib/models/picker-mode-account-sync.tsx",
    "PickerModeAccountSync",
    "useEffect",
    "savePickerModeMutationOptions.mutate",
    "keeps the model picker's mode the person chose with their account",
  ],
  [
    "app/src/lib/organizations/queries.ts",
    "ownOrganizationsQueryOptions",
    "queryFn",
    "workIn",
    WORKS_IN,
  ],
  [
    "app/src/lib/plugins/confirm-returned.ts",
    "useConfirmReturnedConnection",
    "useEffect",
    "confirm.mutate",
    HANDSHAKE,
  ],
  ["app/src/routes/_authed.tsx", "Route", "beforeLoad", "workIn", WORKS_IN],
  [
    "app/src/routes/_authed/_app/channel/new.tsx",
    "Route",
    "beforeLoad",
    "workIn",
    WORKS_IN,
  ],
  [
    "app/src/routes/_authed/_app/connections.$key.tsx",
    "AppConnectionPage",
    "useEffect",
    "connect.mutate",
    CONNECT_PRESSED,
  ],
  [
    "app/src/routes/_authed/_app/connections.$key.tsx",
    "AppConnectionPage",
    "useEffect",
    "retry.mutate",
    CONNECT_PRESSED,
  ],
  [
    "app/src/routes/_authed/_app/reconnect_.$appId.tsx",
    "ReconnectPressed",
    "useEffect",
    "add.mutate",
    CONNECT_PRESSED,
  ],
  [
    "app/src/routes/_authed/_app/reconnect_.$appId.tsx",
    "ReconnectPressed",
    "useEffect",
    "addAtAddress.mutate",
    CONNECT_PRESSED,
  ],
  [
    "app/src/routes/_authed/_app/reconnect_.$appId.tsx",
    "ReconnectPressed",
    "useEffect",
    "addCatalogue.mutate",
    CONNECT_PRESSED,
  ],
  [
    "app/src/components/inbox/finding-source.tsx",
    "useMarkOpened",
    "useEffect",
    "mark.mutate",
    `${READ_MARK}: the first time a finding's page shows it (markCheckInItemOpened keeps the first opening)`,
  ],
  [
    "app/src/routes/_authed/_app/bots.$agentId.index.tsx",
    "OpenBotSettings",
    "useEffect",
    "open.mutate",
    "an address of a Bot's settings lands in that Bot's main chat with the page beside it, as the rail does: the one chat the server keeps per person and Bot (openMainConversation finds it, and makes it only the first time)",
  ],
  [
    "app/src/routes/_authed/_app/new-subthread.tsx",
    "NewSubthread",
    "render",
    "openMainConversation",
    `${PRESSED}: the first message they sent from New Subthread goes, and finds the Bot's main chat it starts under (ConversationView's send)`,
  ],
  [
    "app/src/routes/_authed/onboarding.tsx",
    "OnboardingSteps",
    "useEffect",
    "advance.mutate",
    "keeps the onboarding step the person moved to",
  ],
  [
    "app/src/routes/_authed/terms.tsx",
    "TermsScreen",
    "useEffect",
    "recordOnboardingEvent",
    EVENT,
  ],
  // OpenBot Mobile.
  [
    "mobile/app/_layout.tsx",
    "Layout",
    "useEffect",
    "announceComponents",
    "tells this OpenBot which components this app can draw; starts nothing",
  ],
  [
    "mobile/app/_layout.tsx",
    "Layout",
    "useEffect",
    "registerDevice",
    "keeps notifications on this phone, which the person turned on",
  ],
  [
    "mobile/app/connection.tsx",
    "ConnectionScreen",
    "useEffect",
    "confirmConnection",
    HANDSHAKE,
  ],
  [
    "mobile/app/conversation.tsx",
    "PlainConversation",
    "useEffect",
    "markConversationRead",
    READ_MARK,
  ],
  [
    "mobile/src/onboarding/flow.tsx",
    "OnboardingFlow",
    "useEffect",
    "advanceOnboarding",
    "keeps the onboarding step the person moved to",
  ],
  [
    "mobile/src/shared-conversation/shared-conversation.tsx",
    "SharedConversation",
    "useEffect",
    "markConversationRead",
    READ_MARK,
  ],
  [
    "mobile/src/shared-conversation/use-shared.ts",
    "useSharedPresence",
    "useEffect",
    "joinConversationPresence",
    PRESENCE,
  ],
  // OpenBot Desktop: this computer, as the person set it up.
  [
    "desktop/src/App.tsx",
    "LocalSetup",
    "render",
    'invoke("record_ai_connection_chosen")',
    `${PRESSED}: goes on once the sign-in they chose finishes`,
  ],
  [
    "desktop/src/App.tsx",
    "LocalSetup",
    "render",
    'invoke("record_setup_event")',
    EVENT,
  ],
  [
    "desktop/src/App.tsx",
    "LocalSetup",
    "render",
    'invoke("start_from_status_ended")',
    `${PRESSED}: goes on once the sign-in they chose finishes`,
  ],
  [
    "desktop/src/App.tsx",
    "LocalSetup",
    "render",
    'invoke("start_stack")',
    `${PRESSED}: goes on once the sign-in they chose finishes`,
  ],
  [
    "desktop/src/App.tsx",
    "LocalSetup",
    "useEffect",
    'invoke("record_ai_connection_chosen")',
    "keeps on this computer the AI connection the person chose",
  ],
  [
    "desktop/src/App.tsx",
    "LocalSetup",
    "useEffect",
    'invoke("record_setup_event")',
    EVENT,
  ],
  [
    "desktop/src/App.tsx",
    "LocalSetup",
    "useEffect",
    'invoke("start_early_downloads")',
    "downloads OpenBot's parts to this computer while the person sets it up",
  ],
  [
    "desktop/src/App.tsx",
    "LocalSetup",
    "useEffect",
    'invoke("start_from_status_ended")',
    "tells the Status window a start it asked for is over",
  ],
  [
    "desktop/src/App.tsx",
    "LocalSetup",
    "useEffect",
    'invoke("start_stack")',
    "starts OpenBot again on this computer after a relaunch, as it was set up to run",
  ],
  [
    "desktop/src/App.tsx",
    "Setup",
    "useEffect",
    'invoke("record_setup_event")',
    EVENT,
  ],
  [
    "desktop/src/BusinessBooker.tsx",
    "BusinessBooker",
    "useEffect",
    'invoke("record_setup_event")',
    EVENT,
  ],
];

const key = ({
  file,
  in: within,
  how,
  writes,
}: Pick<Hit, "file" | "in" | "how" | "writes">) =>
  `${file} | ${within} | ${how} | ${writes}`;

/** The writes found in a set of files given by their text, as they'd be on disk. */
function found(files: Record<string, string>): string[] {
  const scan = new OpenWrites((path) => files[path]);
  return Object.keys(files)
    .flatMap((file) => scan.hits(file))
    .map(key);
}

describe("opening a screen writes nothing", () => {
  test("every write a screen sends as it opens is listed, with why", () => {
    const now = [...new Set(openWrites(ROOT).map(key))].sort();
    const listed = EXPECTED.map(([file, within, how, writes]) =>
      key({ file, in: within, how, writes }),
    ).sort();
    // Not listed: make it a press, or list it with why. Listed and gone: take its line out.
    expect(now).toEqual(listed);
  });

  test("finds the Chief of Staff's set-up and first look as opening its page sent them, and not as presses", () => {
    // As it was: a hook ran what it was handed from its Effect, once the plan was read.
    const workOnOpen = `
      import { useEffect } from "react";
      export function useWorkOnOpen(key: string | null, start: () => void): void {
        useEffect(() => {
          if (key === null) return;
          start();
        }, [key, start]);
      }
    `;
    const generated = `
      export const setUpChiefOfStaff = async (organizationId: string, body: unknown) =>
        apiRequest(url(organizationId), { method: "POST", body });
      export const firstChiefOfStaffLook = async (organizationId: string) =>
        apiRequest(url(organizationId), { method: "POST" });
    `;
    const mutations = `
      import { firstChiefOfStaffLook, setUpChiefOfStaff } from "@/lib/api/generated/chief-of-staff/chief-of-staff";
      export function setUpMutationOptions() {
        return { mutationFn: (body: unknown) => setUpChiefOfStaff("o", body) };
      }
      export function firstLookMutationOptions() {
        return { mutationFn: () => firstChiefOfStaffLook("o") };
      }
    `;
    const pageFrame = `
      import { useCallback } from "react";
      import { useMutation } from "@tanstack/react-query";
      import { setUpMutationOptions } from "@/lib/chief-of-staff/mutations";
      import { useWorkOnOpen } from "@/lib/plan/work-on-open";
      export function useChiefOfStaffPage(missing: boolean) {
        const setUp = useMutation(setUpMutationOptions());
        const { mutate } = setUp;
        const makeIt = useCallback(() => mutate({ coverage: [] }), [mutate]);
        useWorkOnOpen(missing ? "chief-of-staff:set-up" : null, makeIt);
        return setUp;
      }
    `;
    const seesMore = `
      import { useCallback } from "react";
      import { useMutation } from "@tanstack/react-query";
      import { firstLookMutationOptions } from "@/lib/chief-of-staff/mutations";
      import { useWorkOnOpen } from "@/lib/plan/work-on-open";
      function useFirstLook(due: boolean) {
        const firstLook = useMutation(firstLookMutationOptions());
        const { mutate } = firstLook;
        const start = useCallback(() => mutate(), [mutate]);
        useWorkOnOpen(due ? "chief-of-staff:first-look" : null, start);
        return firstLook;
      }
    `;
    const shared = {
      "app/src/lib/plan/work-on-open.ts": workOnOpen,
      "app/src/lib/api/generated/chief-of-staff/chief-of-staff.ts": generated,
      "app/src/lib/chief-of-staff/mutations.ts": mutations,
    };
    expect(
      found({
        ...shared,
        "app/src/components/chief-of-staff/page-frame.tsx": pageFrame,
        "app/src/components/chief-of-staff/sees-more.tsx": seesMore,
      }),
    ).toEqual([
      "app/src/components/chief-of-staff/page-frame.tsx | useChiefOfStaffPage | render | setUp.mutate",
      "app/src/components/chief-of-staff/sees-more.tsx | useFirstLook | render | firstLook.mutate",
    ]);
    // As it is now: Set up is a press, and the first look is the press's own.
    const pressed = `
      import { useMutation } from "@tanstack/react-query";
      import { setUpMutationOptions } from "@/lib/chief-of-staff/mutations";
      export function SetUpButton() {
        const setUp = useMutation(setUpMutationOptions());
        return <Button onClick={() => setUp.mutate({ coverage: [] })}>Set up</Button>;
      }
    `;
    expect(
      found({
        ...shared,
        "app/src/components/chief-of-staff/page-frame.tsx": pressed,
      }),
    ).toEqual([]);
  });

  test("finds each way a write runs as a screen opens, and passes each press", () => {
    const client = `
      export async function client(path: string, options: { method?: string } = {}) {
        return fetch(path, { method: options.method ?? "GET" });
      }
    `;
    const helpers = `
      import { client } from "@/lib/client";
      export const wake = (id: string) => client("/api/computers/" + id + "/wake", { method: "POST" });
      export const read = (id: string) => client("/api/computers/" + id);
    `;
    const screens = `
      import { useEffect, useRef } from "react";
      import { useQuery, useMutation } from "@tanstack/react-query";
      import { read, wake } from "@/lib/computers/helpers";
      export const Route = createFileRoute("/c")({
        beforeLoad: () => wake("a"),
        loader: () => read("a"),
      });
      export function Wakes({ id }: { id: string }) {
        useEffect(() => {
          void (async () => {
            await wake(id);
          })();
        }, [id]);
        return null;
      }
      export function Reads({ id }: { id: string }) {
        useEffect(() => {
          void read(id).then(() => undefined);
        }, [id]);
        useQuery({ queryKey: ["c", id], queryFn: () => read(id) });
        const save = useMutation({ mutationFn: () => wake(id) });
        useEffect(() => {
          window.addEventListener("focus", () => save.mutate());
        }, [save]);
        return <button onClick={() => save.mutate()}>Wake</button>;
      }
      export function Latest({ id }: { id: string }) {
        const run = useRef(() => {});
        run.current = () => void wake(id);
        useEffect(() => run.current(), []);
        return null;
      }
      function RunsOnOpen({ onOpen }: { onOpen: () => void }) {
        useEffect(() => onOpen(), [onOpen]);
        return null;
      }
      export function HandsItOn({ id }: { id: string }) {
        return <RunsOnOpen onOpen={() => void wake(id)} />;
      }
      export function Desktop() {
        useEffect(() => {
          void invoke("start_stack");
          void invoke("connection");
        }, []);
        return null;
      }
    `;
    expect(
      found({
        "app/src/lib/client.ts": client,
        "app/src/lib/computers/helpers.ts": helpers,
        "app/src/routes/c.tsx": screens,
      }),
    ).toEqual([
      "app/src/routes/c.tsx | Route | beforeLoad | wake",
      "app/src/routes/c.tsx | Wakes | useEffect | wake",
      "app/src/routes/c.tsx | Latest | useEffect | wake",
      "app/src/routes/c.tsx | HandsItOn | render | wake",
      'app/src/routes/c.tsx | Desktop | useEffect | invoke("start_stack")',
    ]);
  });
});
