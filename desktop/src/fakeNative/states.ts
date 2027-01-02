/*
 * The fake native side's answers for each state of the desktop window, by the page's hash and
 * search: the browser test's scripted `@tauri-apps/api/core`, typed. `#start` is a relaunch whose
 * Start updates OpenBot; otherwise it is a first run. The page's `__fake.download` is what the
 * download poll answers, and setup progress goes out through the control's `emit` as the native
 * side sends it.
 */
import type { Problem } from "../Problem";
import { type FallbackAnswer, nativeControl } from "./control";

/** The page address a state is at. */
export type Where = { hash: string; search: string };

type States = {
  answer: FallbackAnswer;
  finishSetUp: () => void;
  finishInstall: () => void;
  finishUpdate: () => void;
  finishStart: () => void;
};

type MoveApp = {
  appId: string;
  appName: string;
  accountLabel?: string;
  botNames?: string[];
};

const MOVE_APPS: MoveApp[] = [
  {
    appId: "gmail",
    appName: "Gmail",
    accountLabel: "sam@example.com",
    botNames: ["Inbox helper", "Standup"],
  },
  { appId: "slack", appName: "Slack", accountLabel: "Northwind" },
  { appId: "google-drive", appName: "Google Drive" },
];

const MORE_APPS: MoveApp[] = [
  ...MOVE_APPS,
  { appId: "notion", appName: "Notion" },
  { appId: "github", appName: "GitHub", accountLabel: "sam-codes" },
  { appId: "linear", appName: "Linear" },
  {
    appId: "google-calendar",
    appName: "Google Calendar",
    accountLabel: "sam@example.com",
  },
  { appId: "hubspot", appName: "HubSpot" },
];

const SIGN_IN_APPS: MoveApp[] = MOVE_APPS.slice(0, 2);
const KEY_APPS: MoveApp[] = [
  { appId: "fireflies", appName: "Fireflies", botNames: ["Standup"] },
  { appId: "posthog", appName: "PostHog", botNames: ["Metrics"] },
];
const TEAM_WIKI: MoveApp = {
  appId: "team-wiki",
  appName: "Team wiki",
  botNames: ["Research"],
};
const NOT_ALLOWED =
  "Your organization doesn't allow Team wiki yet. Ask an admin to approve it, then connect it here.";
const MOVE_DESTINATIONS = [
  {
    id: "org_northwind",
    name: "Northwind Traders",
    personal: false,
    canMoveIn: true,
  },
  {
    id: "org_mine",
    name: "Sam's organization",
    personal: true,
    canMoveIn: true,
  },
  { id: "org_lab", name: "Research Lab", personal: false, canMoveIn: false },
];

// This app too old for its OpenBot, as the shell says it: connected to an OpenBot (such as OpenBot
// Cloud) that needs a newer app; one whose sign-in ended, as it always was; and the OpenBot on
// this computer needing a newer app once Start has it running.
const CONNECTED_PROBLEMS: Record<string, Problem> = {
  "#connect-app-too-old": {
    said: "The OpenBot at openbot.example.com needs a newer version of this app. Update OpenBot, then connect again.",
    kind: "app-too-old",
  },
  "#connect-app-too-old-security": {
    said: "This version of OpenBot has a security problem. Update to keep using it.",
    kind: "app-too-old-security",
  },
  "#connect-session-ended": {
    said: "The OpenBot at openbot.example.com ended your sign-in. You may have signed out somewhere else, or an admin changed your access. Sign in again to keep going.",
    kind: "session-ended",
  },
  // Offline, or that OpenBot not answering: the sign-in is kept, and the window reconnects.
  "#connect-offline": {
    said: "OpenBot couldn't reach openbot.example.com. Check the address and your network, then try again.",
    kind: "unreachable",
  },
};

// The window signed in at OpenBot's own address, and its page couldn't trade the browser's code for
// its session (`window_sign_in_failed`): the code went stale or was used, OpenBot refused it, or
// nothing answered. The window holds no sign-in then, and the shell puts setup back with a notice:
// the connect screen at that address, saying which.
const WINDOW_NOTICES: Record<string, { kind: string; message: string }> = {
  "#connect-window-expired": {
    message:
      "Your sign-in at openbot.example.com didn't go through. Sign in again to keep going.",
    kind: "sign-in-expired",
  },
  "#connect-window-refused": {
    message:
      "OpenBot couldn't sign you in at openbot.example.com. Try again, or ask whoever runs your OpenBot.",
    kind: "sign-in-failed",
  },
  "#connect-window-unreachable": {
    message:
      "OpenBot couldn't reach openbot.example.com. Check the address and your network, then try again.",
    kind: "unreachable",
  },
};

function createStates(where: Where): States {
  const emit = (name: string, payload: unknown) =>
    nativeControl().emit(name, payload);
  // A relaunch whose update this computer has no room for: OpenBot's own (Windows, C: at 7.4 GB),
  // or the back end's, which the window runs first (a Mac at 8.2 GB).
  const updateShort = where.hash === "#update-short";
  // A relaunch whose own database keeps crashing (SIGKILL, as the kernel's out-of-memory killer
  // sends it): the update refuses to move over it and offers Repair, which then succeeds.
  const databaseCrashing = where.hash === "#database-crashing";
  let databaseRepaired = false;
  // A relaunch whose Start fails, for any reason that is not room or the database: a port taken.
  const startFails = where.hash === "#start-failed";
  const backEndShort = where.hash === "#backend-short";
  // `#updating`: a relaunch that updates OpenBot on this computer, its download running until
  // `__fake.finishUpdate()`. The window shows the update's stages in the sidebar.
  const updatingRelaunch = where.hash === "#updating";
  // `#update-interrupted`: the relaunch after an update was cut part way, which this Start puts back
  // and finishes, until `__fake.finishUpdate()`.
  const updateInterrupted = where.hash === "#update-interrupted";
  const connectedProblem = Object.hasOwn(CONNECTED_PROBLEMS, where.hash)
    ? CONNECTED_PROBLEMS[where.hash]
    : undefined;
  const windowNotice = Object.hasOwn(WINDOW_NOTICES, where.hash)
    ? WINDOW_NOTICES[where.hash]
    : undefined;
  // The same, for a minimum raised because of a security problem.
  const localSecurity = where.hash === "#local-app-too-old-security";
  const localTooOld = where.hash === "#local-app-too-old" || localSecurity;
  // Start finding the release on this computer needs a newer launcher contract than this app
  // speaks.
  const launcherAhead = where.hash === "#local-launcher-ahead";
  // A launch that finds this computer's OpenBot already running, and that it needs a newer app.
  const runningTooOld = where.hash === "#local-app-too-old-running";
  // The same launch, where showing it fails as it could before: the slot the card above lands in.
  const runningFails = where.hash === "#local-running-fails";
  // The update feed has a newer version, so the offer at the top shows too.
  const offered = where.search === "?offer";
  // A build that never updates itself (internal, candidate, or without the updater).
  const internal = where.search === "?internal";
  // `?throws`: the update offer is handed an answer it can't draw, this app's version as an
  // object, so a screen fails to draw as any might.
  const throws = where.search === "?throws";
  // The move to OpenBot Cloud, offered over an OpenBot (Self-Contained) found running:
  // `#move-choice` after an update, and the rest from Settings, at the screen each names (see
  // `moveAnswer`).
  const move = where.hash.startsWith("#move-") ? where.hash.slice(6) : null;
  // `#move-first`: a relaunch after the update, OpenBot stopped and due an update of its own, with
  // the move due. The window asks before anything starts; the update runs until
  // `__fake.finishUpdate()`.
  const moveFirst = move === "first";
  const carriedMove = Boolean(move?.endsWith("-carried"));
  let finishUpdate: (value: unknown) => void = () => {};
  const updated = new Promise((resolve) => {
    finishUpdate = resolve;
  });
  // A relaunch whose image list something outside OpenBot deleted: Start refuses it as an
  // unfinished install, as start_stack does, and the window installs before it starts again.
  // Offline here, so that install fails and the window says so.
  const imageListGone = where.hash === "#image-list-gone";
  // A relaunch whose saved connection is a Google sign-in for Gemini, which Gemini no longer takes.
  const googleSignInEnded = where.hash === "#google-sign-in-ended";
  // A relaunch whose evaluation licence ended, its backend stopped, as on a dogfooding Mac 30 days
  // after setup. CopilotKit asks for the agreement again, so the renewal OpenBot asks for on its
  // own is refused until the person accepts it in the window.
  // `-short-disk`: on a Mac with less free disk than first setup needs (27 GB against 40 GiB), as
  // two Macs on 1.2.22 had. The shell checks that room only for first setup (`window_terms`).
  const licenceShortDisk = where.hash === "#licence-ended-short-disk";
  // `?short-disk` and `?short-memory`: the Account step's check finds Docker Desktop too small, with
  // the figures a Mac reports with Docker's 64 GB disk 12 GB free (the CLI asks 15 GB and 5% of the
  // disk), or with Docker's memory limit at 4 GB, which leaves its containers 3.6 GB.
  const accountShort =
    where.search === "?short-disk"
      ? "disk"
      : where.search === "?short-memory"
        ? "memory"
        : null;
  // `#licence-elsewhere`: the licence is Globex's, and the CopilotKit sign-in was moved to Acme in
  // a terminal, as on a Mac on 1.2.23. The shell doesn't send a renewal that would be refused
  // (`local_eval::renew_checked`), and says so until the person signs in to Globex.
  // `#licence-unverified`: the licence service refuses it with the sign-in in the licence's own
  // organization, as for a licence it withdrew.
  const licenceElsewhere = where.hash === "#licence-elsewhere";
  const licenceUnverified = where.hash === "#licence-unverified";
  let signedInToLicence = false;
  // Whether the browser has the licence's organization open, which the approval page signs in to.
  let browserOnLicence = false;
  const licenceEnded =
    where.hash === "#licence-ended" ||
    licenceShortDisk ||
    licenceElsewhere ||
    licenceUnverified;
  let licenceRenewed = false;
  // Found running by the launch is a relaunch too: an installation set up and started before.
  const relaunch =
    where.hash === "#start" ||
    updatingRelaunch ||
    updateInterrupted ||
    updateShort ||
    databaseCrashing ||
    startFails ||
    backEndShort ||
    localTooOld ||
    runningTooOld ||
    launcherAhead ||
    imageListGone ||
    googleSignInEnded ||
    licenceEnded ||
    Boolean(move);
  const MOVE_PREVIEW = {
    counts: [
      { kind: "bots", count: 3 },
      { kind: "skills", count: 9 },
      { kind: "conversations", count: 37 },
      { kind: "messages", count: 2814 },
      { kind: "memories", count: 52 },
      { kind: "routines", count: 3 },
      { kind: "goals", count: 1 },
      { kind: "check-ins", count: 2 },
      { kind: "files", count: 64 },
      { kind: "settings", count: 1 },
    ],
    apps:
      move === "confirm-many"
        ? MORE_APPS
        : carriedMove
          ? SIGN_IN_APPS
          : MOVE_APPS,
    ...(carriedMove ? { carried: [...KEY_APPS, TEAM_WIKI] } : {}),
    // `#move-first` is measured again once its update has added the new release's files.
    footprintBytes: moveFirst ? 26_600_000_000 : 20_200_000_000,
    modelKeysAvailable: true,
  };
  function moveAnswer(command: string): unknown {
    // `#move-done-confirm`: the move done, its removal waiting for the person, as on a Mac on
    // 1.2.x: one item not kept, so the box to remove without it shows, and the skills lines above
    // the buttons.
    // `#move-done-kept`: the same, and Remove keeps the earlier OpenBot after the routines went, as
    // this release does after a move to OpenBot Cloud (`Finished::Kept`): nothing removed, and why
    // first.
    // `#move-done-skills`: the same with Skills that didn't come along, and the box to have the
    // earlier OpenBot removed with them. `#move-done-stays`: the shell says why it stays.
    const confirming =
      move === "done-confirm" ||
      move === "done-kept" ||
      move === "done-skills" ||
      move === "done-stays";
    if (move === "done-kept" && command === "move_confirm") return null;
    if (move === "done-kept" && command === "move_finish")
      return {
        notes: [
          "OpenBot stays on this computer: this version keeps the earlier OpenBot and doesn't remove it. Your routines now run in OpenBot Cloud.",
        ],
        leftBehind: [],
        removed: false,
        toConfirm: null,
      };
    if (confirming && command === "move_earlier_text")
      return [
        [
          { text: "instructions: Plan my week every Monday.", look: "shown" },
          { text: "time: 06:30", look: "shown" },
          { text: null, look: "missing" },
        ],
      ];
    // `#move-waiting`: a relaunch with the move to OpenBot Cloud waiting for the person to confirm,
    // the earlier OpenBot's text for each noted item kept by the move (one not kept).
    if (move === "waiting") {
      if (command === "connection")
        return { mode: "local", address: null, signedIn: false };
      if (command === "move_waiting_now")
        return {
          key: "k1",
          notes: [
            {
              text: "Some things changed on your earlier OpenBot since your last move, and stay as they are here. Copy what you want to keep before you remove it.",
              items: [
                "Bot Planner: may have changed on your earlier OpenBot; copy what you want from it",
                "Routine Mornings: time changed on your earlier OpenBot and here; copy what you want from it",
                "Bot Ghost: may have changed on your earlier OpenBot; copy what you want from it",
              ],
              actFirst: true,
            },
          ],
        };
      if (command === "move_earlier_text")
        return [
          [
            {
              text: "instructions: Plan my week every Monday.\nKeep Fridays free for deep work.\ndescription: Plans the week ahead",
              look: "shown",
            },
            { text: "time: 06:30", look: "shown" },
            { text: null, look: "nothing" },
          ],
        ];
      if (command === "move_save_earlier")
        return {
          path: "/Users/you/Documents/Earlier OpenBot.txt",
          files: null,
          inCopy: [[true, true, true]],
          notSaved: [],
        };
    }
    // `#move-unanswered`: a relaunch with a move whose last check got no answer, which can be given
    // up; `#move-unanswered-held`: the same, where its routines may already run in OpenBot Cloud.
    if (move === "unanswered" || move === "unanswered-held") {
      if (command === "connection")
        return { mode: "local", address: null, signedIn: false };
      if (command === "move_waiting_now")
        return {
          key: "k1",
          notes: [],
          checked: false,
          confirmNeeded: false,
          wayBack: move === "unanswered",
          ...(move === "unanswered-held"
            ? {
                noWayBack:
                  "OpenBot on this computer is stopped, and nothing was removed from it. Your routines may already run in OpenBot Cloud, so it can't start here too. Next, check the move again.",
              }
            : {}),
        };
      if (command === "move_earlier_text") return [];
    }
    if (command === "move_offer")
      return {
        due: true,
        fromSettings: move !== "choice" && !moveFirst,
        footprintBytes: moveFirst ? 23_100_000_000 : 20_200_000_000,
      };
    if (command === "move_preview")
      return move === "confirm-loading" ? new Promise(() => {}) : MOVE_PREVIEW;
    if (command === "move_destinations") {
      if (move === "where") return MOVE_DESTINATIONS;
      if (move === "not-allowed")
        return [{ ...MOVE_DESTINATIONS[1], canMoveIn: true }];
      return undefined;
    }
    if (command !== "move_to_cloud") return undefined;
    const progress = (stage: string, state: string, share?: number) =>
      emit("move:progress", { stage, state, progress: share });
    if (move === "not-allowed") {
      progress("sign-in", "done");
      throw {
        said: "An admin of Northwind Traders hasn't let you use Bots there. Ask them to let you, or choose another organization.",
        detail: null,
        kind: "move-not-allowed",
      };
    }
    if (move === "signin") {
      progress("sign-in", "running");
      return new Promise(() => {});
    }
    progress("sign-in", "done");
    progress("export", "done");
    // OpenBot Cloud stopped the import and said why: a conversation it won't overwrite.
    if (move === "stopped") {
      progress("upload", "done");
      progress("import", "running");
      throw {
        said: "\"Field Researcher\" has new messages on your computer, and was also carried on in OpenBot Cloud. OpenBot won't overwrite what was said in OpenBot Cloud, so the new messages can't move.",
        detail: null,
        kind: "move-stopped",
      } satisfies Problem;
    }
    progress("upload", "running", 0.42);
    if (move === "midway") return new Promise(() => {});
    if (move === "failed")
      throw {
        said: "OpenBot couldn't send everything to OpenBot Cloud. Check your internet connection and try again.",
        kind: "move-failed",
      } satisfies Problem;
    // As most real failures are: with the technical details for the log.
    if (move === "failed-detail")
      throw {
        said: "OpenBot couldn't send everything to OpenBot Cloud. Check your internet connection and try again.",
        detail:
          "part 3 of 7: the connection was reset while sending (tried 3 times over 41s); the last try answered 502 bad-gateway with no body",
        kind: "move-failed",
      } satisfies Problem;
    // `#move-done-held`: as on a Mac, the disk shows 4.5 of the 20.2 GB removed free so far.
    // `#move-done-ai`: OpenBot Cloud still needs the person's AI, so the result leads with it.
    return {
      connectAi: move === "done-ai" || move === "done-ai-carried",
      removedBytes: 20_200_000_000,
      diskGainedBytes: move === "done-held" ? 4_500_000_000 : 20_100_000_000,
      apps: carriedMove
        ? [...SIGN_IN_APPS, { ...TEAM_WIKI, reason: NOT_ALLOWED }]
        : MOVE_APPS,
      ...(carriedMove ? { carried: KEY_APPS } : {}),
      notes:
        move === "done" || move === "done-held"
          ? [
              "Research runs on an ordinary computer here, because OpenBot Cloud has no isolated computers.",
            ]
          : [],
      leftBehind:
        move === "done-left"
          ? [
              "Some of OpenBot's software is still on this computer. Restart your computer to finish removing it.",
            ]
          : [],
      account: {
        email: "sam.longname-for-wrapping@example.com",
        organization: "Sam's organization",
      },
      ...(confirming
        ? {
            toConfirm: {
              key: "k1",
              checked: true,
              confirmNeeded: true,
              released: false,
              quarantine: "nothing",
              skillsLeft: { sourceRemoved: true, filesStay: true },
              notes: [
                {
                  text: "Some things changed on your earlier OpenBot since your last move, and stay as they are here. Copy what you want to keep before you remove it.",
                  items: [
                    "Bot Planner: may have changed on your earlier OpenBot; copy what you want from it",
                    "Routine Mornings: time changed on your earlier OpenBot and here; copy what you want from it",
                    "Bot Ghost: may have changed on your earlier OpenBot; copy what you want from it",
                  ],
                  actFirst: true,
                },
              ],
              // As this release tells every move from Regular: finishing keeps it.
              sourceStays: move === "done-kept",
              ...(move === "done-skills"
                ? {
                    numbers: [
                      {
                        label: "Files",
                        leftOut: 3,
                        keptFirstCopy: 0,
                        noLongerHere: 1,
                      },
                    ],
                    skillsLeftOut: { own: ["Weekly digest", ""], others: 2 },
                    skillsChoice: true,
                  }
                : {}),
              ...(move === "done-stays"
                ? {
                    staysWhy:
                      "OpenBot couldn't check that every Skill arrived, so your earlier OpenBot stays on this computer, and nothing of it is removed.",
                  }
                : {}),
            },
          }
        : {}),
    };
  }
  const signingIn = where.hash === "#signin";
  const installing = where.hash === "#licence-installing";
  const pausing = where.hash === "#pause-podman";
  // Signed in already, the CLI taking two seconds to say so, as on Windows G.
  const slowCheck = where.hash === "#licence-slow";
  // A first install whose connect step stops partway, as on a Mac on 1.1.0-rc.1.
  const connectFails = where.hash === "#connect-fails";
  const licence = where.hash === "#licence" || installing || slowCheck;
  let finishInstall: (value: null) => void = () => {};
  const installed = new Promise<null>((resolve) => {
    finishInstall = resolve;
  });
  const stack = {
    id: "local-abc123",
    installedRelease: "0.16.0-rc.10",
    step: "ready",
    urls: {
      api: "http://127.0.0.1:64770",
      dashboard: "http://127.0.0.1:64771",
      gateway: "ws://127.0.0.1:64772",
    },
    hasFailedStep: false,
    updateInProgress: false,
    unfinishedUpdate: null,
    observed: null,
  };
  const status = (readiness: string, licence: string) => ({
    outcome: "completed",
    stack,
    reason: null,
    readiness,
    licence,
    licenceExpiresAt: null,
    checksPassed: false,
  });
  let finishSetUp: (value: ReturnType<typeof status>) => void = () => {};
  const setUp = new Promise<ReturnType<typeof status>>((resolve) => {
    finishSetUp = resolve;
  });
  // OpenBot's own start, which stays running until `__fake.finishStart` brings OpenBot up.
  let finishStart: (value: null) => void = () => {};
  const started = new Promise<null>((resolve) => {
    finishStart = resolve;
  });
  const none = { openai: false, anthropic: false };

  /*
   * `#first-run`: a first run that can be clicked through, for the workbench's Setup view. The
   * person is not signed in to CopilotKit and has not accepted the agreement. Sign-in waits until
   * the person opens the approval page from the window (opening it stands in for approving it in
   * the browser). The agreement waits for Accept. Then setup finishes after a few seconds.
   */
  const firstRun = where.hash === "#first-run";
  const SIGN_IN_PAGE = {
    url: "https://dashboard.copilotkit.ai/cli-auth/device?user_code=WXYZ-2345",
    userCode: "WXYZ-2345",
  };
  let firstRunSignedIn = false;
  let firstRunAccepted = false;
  let approve: ((answer: { signedIn: boolean }) => void) | null = null;
  const firstRunAnswer = (
    command: string,
    args: Record<string, unknown> | undefined,
  ): unknown => {
    switch (command) {
      case "sign_in_to_copilotkit":
        if (firstRunSignedIn) return { signedIn: true };
        return new Promise((resolve) => {
          approve = resolve;
        });
      case "copilotkit_sign_in_page":
        return firstRunSignedIn ? null : SIGN_IN_PAGE;
      case "plugin:opener|open_url":
        if (args?.url === SIGN_IN_PAGE.url && approve) {
          const signedIn = approve;
          approve = null;
          setTimeout(() => {
            firstRunSignedIn = true;
            signedIn({ signedIn: true });
          }, 1000);
        }
        return null;
      case "local_eval_terms":
        return {
          status: "required",
          accepted: firstRunAccepted,
          version: "developer-edition-2026-10-01-web",
          url: "https://copilotkit.ai/legal/developer-edition",
          organizationName: "Acme",
        };
      case "set_up_local_eval":
        if (typeof args?.acceptedEulaVersion === "string")
          firstRunAccepted = true;
        return new Promise((resolve) =>
          setTimeout(() => resolve(status("starting", "valid")), 5000),
        );
      default:
        return undefined;
    }
  };

  const answer: FallbackAnswer = (command, args) => {
    const fake = globalThis.__fake;
    if (firstRun) {
      const found = firstRunAnswer(command, args);
      if (found !== undefined) return found;
    }
    if (throws && command === "app_update_offer")
      return {
        version: "1.3.0",
        current: { broken: true },
        installing: null,
        updatesItself: true,
        ready: null,
      };
    if (connectedProblem && command === "connection")
      return {
        mode: "connected",
        address: "https://openbot.example.com",
        signedIn: true,
      };
    if (connectedProblem && command === "show_connected")
      throw connectedProblem;
    if (windowNotice && command === "connection")
      return {
        mode: "connected",
        address: "https://openbot.example.com",
        signedIn: false,
      };
    if (windowNotice && command === "take_connection_notice")
      return windowNotice;
    if (
      (runningTooOld || runningFails || (move && !moveFirst)) &&
      command === "already_running"
    )
      return true;
    if (move) {
      const moved = moveAnswer(command);
      if (moved !== undefined) return moved;
    }
    if (runningFails && command === "show_openbot")
      throw {
        said: "Part of OpenBot needs recovery. Try starting OpenBot once more.",
      } satisfies Problem;
    if (localSecurity && command === "show_openbot")
      throw {
        said: "This version of OpenBot has a security problem. Update to keep using it.",
        detail:
          "the deployment's minimumClients.desktop is 1.2.0, raised for a security problem (securityMinimumClients); this app is desktop/1.1.0 and speaks v2",
        kind: "app-too-old-security",
      } satisfies Problem;
    if ((localTooOld || runningTooOld) && command === "show_openbot")
      throw {
        said: "The OpenBot on this computer needs a newer version of this app. Update OpenBot to keep going.",
        detail:
          "the deployment's minimumClients.desktop is 1.2.0; this app is desktop/1.1.0 and speaks v2",
        kind: "app-too-old",
      } satisfies Problem;
    if (
      (connectedProblem || localTooOld || runningTooOld || launcherAhead) &&
      command === "app_update_offer"
    )
      return {
        version: offered ? "1.2.0" : null,
        current: "1.1.0",
        installing: null,
        updatesItself: !internal,
        ready: null,
      };
    switch (command) {
      case "windows_restart_pending":
      case "take_ai_connection_change":
      case "already_running":
        return false;
      case "default_root":
        return "/Users/you/OpenBot";
      case "already_configured":
        return relaunch
          ? {
              values: googleSignInEnded
                ? { BOT_MODEL: "gemini-3.1-pro-preview" }
                : {},
              saved: googleSignInEnded
                ? {
                    modelApiKeys: none,
                    modelSessions: { ...none, google: true },
                    model: "google-oauth",
                  }
                : {
                    modelApiKeys: { openai: true, anthropic: false },
                    modelSessions: none,
                    model: "open-ai-api-key",
                  },
              launch: { harness: { id: "langgraph" } },
              interruptedUpdate: updateInterrupted,
              localEval: {
                stack: "local-abc123",
                ownership: "created",
                phase: "installed",
                connected: true,
              },
            }
          : where.hash === "#chatgpt-changed"
            ? {
                values: {},
                saved: {
                  modelApiKeys: none,
                  modelSessions: none,
                  model: "chat-gpt-plan",
                  chatgptSignInChanged: true,
                },
              }
            : where.hash === "#chatgpt-saved"
              ? {
                  values: {},
                  saved: {
                    modelApiKeys: none,
                    modelSessions: { openai: true, anthropic: false },
                    model: "chat-gpt-plan",
                  },
                }
              : {
                  values: {},
                  saved: { modelApiKeys: none, modelSessions: none },
                };
      case "upgrade_due":
        return relaunch &&
          !localTooOld &&
          !runningTooOld &&
          !launcherAhead &&
          !imageListGone &&
          !googleSignInEnded &&
          !startFails
          ? { from: "1.0.0", to: "1.0.1" }
          : null;
      case "repair_database":
        databaseRepaired = true;
        return "OpenBot's database is repaired. Your backup is in your OpenBot folder.";
      case "upgrade_and_start":
        if (databaseCrashing && !databaseRepaired)
          throw {
            said: "OpenBot's database keeps crashing, so OpenBot didn't update and nothing was changed. Your computer's container engine is running out of memory, and Repair alone may not stop it.",
            detail:
              "database health: killed (3 crash restarts in the window, last signal 9, 0 container restarts)",
            repair_database: true,
            out_of_memory: true,
          };
        if (updateShort)
          throw {
            said: "There isn't room on this computer for the update, so nothing changed.",
            shortfall: {
              podman: true,
              cpu: false,
              memory: false,
              disk: true,
              diskGb: "7.4",
              wsl: true,
              drive: "C:",
              freeOnDrive: true,
              updating: true,
              neededGb: "13",
            },
          };
        if (moveFirst) {
          emit("setup:progress", {
            step: "release",
            ok: true,
            running: true,
            detail:
              "Updating OpenBot. Your Bots, sign-ins and data stay as they are.",
          });
          return updated;
        }
        if (updateInterrupted) {
          emit("setup:progress", {
            step: "release",
            ok: true,
            running: true,
            detail: "Putting back the version OpenBot was updating from.",
          });
          return updated;
        }
        if (updatingRelaunch) {
          emit("setup:progress", {
            step: "release",
            ok: true,
            running: true,
            detail: "Downloading the update.",
          });
          return updated;
        }
        return new Promise(() => {});
      case "providers":
        // As provider::catalogue lists them.
        return [
          {
            id: "openai",
            name: "OpenAI",
            summary: "Sign in with ChatGPT Plus, Pro, Team or Enterprise.",
            logins: ["plan", "api-key"],
            mark: "openai",
            caution: null,
          },
          {
            id: "anthropic",
            name: "Anthropic",
            summary: "Sign in with a Claude Pro, Max, Team or Enterprise plan.",
            logins: ["plan", "api-key"],
            mark: "anthropic",
            caution: null,
          },
          {
            id: "google",
            name: "Google Gemini",
            summary: "Use a Google AI Studio key for the Gemini API.",
            logins: ["endpoint"],
            mark: null,
            caution: null,
          },
          {
            id: "xai",
            name: "Grok",
            summary: "Use a Grok API key or sign in to your Grok account.",
            logins: ["endpoint", "oauth"],
            mark: null,
            caution: null,
          },
          {
            id: "openrouter",
            name: "OpenRouter",
            summary:
              "Use an OpenRouter API key for models from many providers.",
            logins: ["endpoint"],
            mark: "openrouter",
            caution: null,
          },
          {
            id: "openai-compatible",
            name: "Any OpenAI-compatible endpoint",
            summary:
              "Azure, Bedrock, Mistral, DeepSeek, Ollama, vLLM or your own.",
            logins: ["endpoint"],
            mark: null,
            caution: null,
          },
          {
            id: "litellm",
            name: "LiteLLM",
            summary:
              "Use your own LiteLLM proxy for models from many providers.",
            logins: ["endpoint"],
            mark: "litellm",
            caution: null,
          },
          {
            id: "trustedrouter",
            name: "TrustedRouter",
            summary:
              "Sign in with TrustedRouter or use an API key for many providers.",
            logins: ["oauth", "endpoint"],
            mark: "trustedrouter",
            caution: null,
          },
          {
            id: "privatemode",
            name: "Privatemode AI",
            summary:
              "Use a Privatemode AI API key for models run in confidential computing.",
            logins: ["endpoint"],
            mark: "privatemode",
            caution: null,
          },
          {
            id: "bedrock",
            name: "Amazon Bedrock",
            summary:
              "Use an Amazon Bedrock API key for models in your AWS account.",
            logins: ["endpoint"],
            mark: null,
            caution: null,
          },
        ];
      case "prepare_installation":
        if (pausing) {
          // A Mac whose own Podman OpenBot can't use: Install waits for the person's yes.
          emit("setup:progress", {
            step: "pause-podman",
            ok: true,
            running: true,
            asks: true,
            detail:
              "Your Podman is set up in a way OpenBot can't use. OpenBot will use its own, and pause yours while OpenBot is running. Yours starts again when you quit OpenBot.",
          });
          return new Promise(() => {});
        }
        emit("setup:progress", {
          step: "engine",
          ok: true,
          running: false,
          detail: "The software OpenBot runs on is ready.",
        });
        // Offline, so the install Start asked for cannot download the list again.
        if (imageListGone) {
          emit("setup:progress", {
            step: "deployment",
            ok: false,
            running: false,
            detail:
              "could not fetch the image list for v1.1.2: error sending request",
          });
          throw {
            said: "OpenBot could not download what it needs to run. Check the internet connection and try again.",
            detail:
              "could not fetch the image list for v1.1.2: error sending request",
          } satisfies Problem;
        }
        return installing
          ? installed
          : new Promise((resolve) => setTimeout(() => resolve(null), 50));
      // The organization chooser, opened from the card: the browser now signs in to Globex.
      case "plugin:opener|open_url":
        if (
          licenceElsewhere &&
          typeof args?.url === "string" &&
          args.url.endsWith("/org")
        )
          browserOnLicence = true;
        return null;
      case "sign_in_to_copilotkit":
        if (slowCheck)
          return new Promise((resolve) =>
            setTimeout(() => resolve({ signedIn: true }), 1500),
          );
        // As the real CLI: a sign-in that still works is kept, with no browser, in its own
        // organization (`already_authenticated`), unless OpenBot signs it out first. The approval
        // page then signs in to the organization the browser has open.
        if (licenceElsewhere) {
          if (args?.switchAccount !== true)
            return { signedIn: true, alreadySignedIn: true };
          signedInToLicence = browserOnLicence;
          return { signedIn: true, alreadySignedIn: false };
        }
        signedInToLicence = true;
        return signingIn ? new Promise(() => {}) : { signedIn: true };
      case "copilotkit_sign_in_page":
        return signingIn
          ? {
              url: "https://dashboard.copilotkit.ai/cli-auth/device?user_code=WXYZ-2345",
              userCode: "WXYZ-2345",
            }
          : null;
      case "allow_pause_podman":
        return true;
      case "local_eval_terms":
        if (pausing) return { status: "engine-not-ready" };
        if (accountShort)
          return {
            status: "engine-too-small",
            podman: false,
            cpu: false,
            memory: accountShort === "memory",
            disk: accountShort === "disk",
            ...(accountShort === "disk"
              ? { diskGb: "12", neededGb: "19" }
              : {}),
          };
        if (licenceShortDisk && args?.renewal !== true)
          return {
            status: "engine-too-small",
            podman: true,
            cpu: false,
            memory: false,
            disk: true,
            diskGb: "26.4",
            freeOnDrive: true,
            mac: true,
          };
        return {
          status: "required",
          accepted: !licence,
          version: "developer-edition-2026-10-01-web",
          url: "https://copilotkit.ai/legal/developer-edition",
          organizationName: "Acme",
        };
      case "set_up_local_eval":
        return setUp;
      // `local renew`: refused for the agreement until the person accepted it in the window.
      case "renew_local_eval":
        if (licenceElsewhere && !signedInToLicence)
          return {
            outcome: "blocked",
            stack: null,
            reason: "other-organization",
            readiness: "unknown",
            licence: "unknown",
            licenceExpiresAt: null,
            licenceOrganization: "Globex",
            signedInOrganization: "Acme",
            checksPassed: false,
          };
        if (licenceUnverified)
          return {
            outcome: "failed",
            stack: null,
            reason: "licence-unverified",
            readiness: "unknown",
            licence: "unknown",
            licenceExpiresAt: null,
            licenceOrganization: "Acme",
            signedInOrganization: "Acme",
            checksPassed: false,
          };
        if (typeof args?.acceptedEulaVersion !== "string")
          return {
            outcome: "blocked",
            stack: null,
            reason: "eula-acceptance-required",
            readiness: "unknown",
            licence: "unknown",
            licenceExpiresAt: null,
            checksPassed: false,
          };
        licenceRenewed = true;
        return { ...status("unknown", "unknown"), checksPassed: false };
      case "local_eval_download":
        return fake?.download;
      case "connect_local_eval":
        return connectFails
          ? {
              outcome: "failed",
              stack: null,
              reason: "local-command-failed",
              conflicted: false,
            }
          : { outcome: "completed", stack, reason: null, conflicted: false };
      case "run_local_eval":
        if (backEndShort && args?.action === "update")
          return {
            outcome: "blocked",
            stack: null,
            reason: "resources-short",
            readiness: "unknown",
            licence: "unknown",
            licenceExpiresAt: null,
            checksPassed: false,
            shortfall: {
              podman: true,
              cpu: false,
              memory: false,
              disk: true,
              diskGb: "8.2",
              freeOnDrive: true,
              mac: true,
              updating: true,
              neededGb: "13",
            },
          };
        if (backEndShort)
          return { ...status("ready", "valid"), updateTo: "0.16.0-rc.13" };
        if (licenceEnded && !licenceRenewed)
          return {
            ...status("stopped", "expired"),
            licenceExpiresAt: "2026-12-09T22:41:39.000Z",
          };
        // The Status window's services, stopped until the main window's Start brings them up.
        if (where.search === "?started" && !fake?.up)
          return status("stopped", "valid");
        return status("ready", "valid");
      // OpenBot's own start, the step's last row: it stays there for the test to look at, until
      // `__fake.finishStart`.
      // Running, when the window is about to find it needs a newer app. Refused, when the release
      // laid out needs a newer launcher contract than this app speaks.
      case "start_stack":
        if (startFails)
          throw {
            said: "Something else on this computer is using a port OpenBot needs. Close it, or restart the computer, and try again.",
            detail: "Bind for 0.0.0.0:3010 failed: port is already allocated",
          } satisfies Problem;
        if (imageListGone)
          throw {
            said: "Finish installing OpenBot's local software before signing in or starting. Return to Install and try again.",
            detail:
              "The image list /Users/you/OpenBot/container-images.json is missing. Install downloads it again.",
            connection: "installation",
          } satisfies Problem;
        if (launcherAhead)
          throw {
            said: "The OpenBot on this computer needs a newer version of this app. Update OpenBot to keep going.",
            detail:
              "OpenBot v1.3.0 needs launcherApi 2; this app is v1.1.1 and speaks launcherApi 1",
            kind: "app-too-old",
          } satisfies Problem;
        return localTooOld ? null : started;
      // The Status window (`#status`): everything running, or, at `?stopped#status`, all of it
      // stopped as Stop leaves it, the software OpenBot runs on still running. At
      // `?updating#status`, stopped by an update of OpenBot. At `?started#status`, stopped until
      // `__fake.up`, as when the main window's Start brings everything up.
      case "desktop_status": {
        const stopped =
          where.search === "?stopped" ||
          where.search === "?updating" ||
          (where.search === "?started" && !fake?.up);
        return {
          updating: where.search === "?updating",
          openbotRunning: !stopped,
          openbotHeld: !stopped,
          processes: [],
          containers: stopped
            ? []
            : [
                { name: "openbot-desktop-server-1", memoryBytes: 200000000 },
                { name: "openbot-desktop-worker-1", memoryBytes: 50000000 },
                { name: "openbot-desktop-postgres-1", memoryBytes: 150000000 },
              ],
          intelligenceStack: "local-abc123",
          intelligenceContainers: stopped
            ? []
            : [{ name: "k3d-local-abc123-server-0", memoryBytes: 2400000000 }],
          engine: "docker",
          root: "/Users/you/OpenBot",
          appPort: stopped ? null : 3010,
          version: "1.1.0",
          build: "internal",
          logFolder: "/Users/you/Library/Logs/ai.copilotkit.openbot.desktop",
        };
      }
      // Usage data as a first run finds it: shared until the person says otherwise.
      case "plugin:openbot-desktop|usage_data":
        return { shared: true, offByEnvironment: false };
      case "plugin:openbot-desktop|set_usage_data":
        return { shared: false, offByEnvironment: false };
      default:
        return null;
    }
  };

  return {
    answer,
    finishSetUp: () => finishSetUp(status("starting", "valid")),
    finishInstall: () => finishInstall(null),
    finishUpdate: () =>
      finishUpdate({ from: "1.1.3", to: "1.2.0", moved: true }),
    finishStart: () => finishStart(null),
  };
}

/** The fake native side's answer to each command, for the state at `where`. */
export function stateAnswer(where: Where): FallbackAnswer {
  return createStates(where).answer;
}

/**
 * Makes the page's state, by its own hash and search, the control's fallback answer.
 * `__fake.finishSetUp` ends the rest of OpenBot setting up behind the AI step, and
 * `__fake.finishInstall` ends the install at `#licence-installing`. `__fake.download` is what the
 * download poll answers, `__fake.up` brings the Status window's services up at
 * `?started#status`, and `__fake.finishUpdate` ends the update at `#move-first`, `#updating` and
 * `#update-interrupted`.
 */
export function installStates(): void {
  const states = createStates({
    hash: location.hash,
    search: location.search,
  });
  nativeControl().setFallback(states.answer);
  globalThis.__fake ??= { listeners: {}, download: null };
  const fake = globalThis.__fake;
  fake.finishSetUp = states.finishSetUp;
  fake.finishInstall = states.finishInstall;
  fake.finishUpdate = states.finishUpdate;
  fake.finishStart = states.finishStart;
  fake.download ??= null;
}
