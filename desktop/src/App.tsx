import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { equalJitter } from "../../shared/retry-wait";
import { CheckForUpdates } from "./CheckForUpdates";
import { cloudEnabled } from "./CloudSignIn";
import { CopilotKitAccount } from "./CopilotKitAccount";
import { EarlierVersion } from "./EarlierVersion";
import {
  EarlyDownloadsLine,
  earlyDownload,
  earlyDownloadsMeasured,
  useEarlyDownloads,
} from "./EarlyDownloads";
import { handover, leaveFor } from "./handover";
import { currentChoice, DEFAULT_HARNESS, type HarnessChoice } from "./harness";
import { isHttpEndpointUrl } from "./http-endpoint-url";
import {
  type DataKept,
  firstRunRows,
  LocalIntelligence,
  type LocalStartable,
  LocalStatus,
  type StartOutcome,
  startFailed,
  useLocalSequence,
} from "./LocalIntelligence";
import {
  intelligenceStopProblem,
  offerLocalIntelligence,
  splitStopFailure,
} from "./localEvalCli";
import {
  ROOM_HEADING,
  ROOM_REASON,
  resourcesShortSaid,
  updateRoomShort,
} from "./localReadiness";
import {
  MoveConfirm,
  moveWaitingNow,
  NO_MOVE_WAITING,
  type ToConfirm,
} from "./MoveConfirm";
import {
  askMoveOffer,
  type MoveHere,
  MoveNotices,
  type MoveOffer,
  MoveToCloud,
  moveOffered,
} from "./MoveToCloud";
import { NativeEvaluationAccount } from "./NativeEvaluationAccount";
import { NativeStartSteps, nativeStartBegins } from "./NativePartProgress";
import { REGULAR } from "./nativeBuild";
import { PausePodman, PodmanGoAhead } from "./PodmanGoAhead";
import {
  asProblem,
  DATABASE_CRASHING_HEADING,
  databaseCrashingSaid,
  Failure,
  InlineFailure,
  type Problem,
  RepairDatabase,
  TroubleshootingLogs,
} from "./Problem";
import {
  type HeldConfiguration,
  type ModelChoice,
  ProviderPicker,
  recordedModel,
} from "./ProviderPicker";
import {
  Scv1Blocked,
  type Scv1Carried,
  Scv1Carry,
  Scv1LeftoversResult,
  Scv1MoveRun,
  type Scv1Pending,
  scv1Choice,
  scv1Found,
  scv1Leftovers,
  scv1MovedToCloud,
  scv1Pending,
} from "./Scv1Move";
import { Lockup, Sections, SetupRail } from "./Sections";
import { SetupPage } from "./SetupPage";
import {
  engineNow,
  goAheadNow,
  handOffNow,
  INSTALL_BLURB,
  installingBehind,
  type Progress,
  pauseOfferNow,
  plainInstallSteps,
  SetupProgress,
  StatusLine,
  spins,
  trayPlace,
} from "./SetupProgress";
import { ShuttingDown, useQuitStatus } from "./ShuttingDown";
import { StartFresh } from "./StartFresh";
import { tellStatusWindowStartIsOver } from "./statusWindowTold";
import {
  harnessChoiceEvent,
  modelChoiceEvent,
  recordSetupEvent,
  type SetupStep,
} from "./telemetry";
import { choseThisComputer, rememberThisComputer } from "./thisComputer";
import { AppTooOld, appTooOld, forSecurity } from "./UpdateOpenBot";
import { UsageDataChoice } from "./UsageDataChoice";
import { type Hosting, Welcome } from "./Welcome";
import {
  type Blocker,
  fixesItself,
  WindowsBlocker,
  WindowsRestart,
} from "./WindowsBlocker";

type AlreadyConfigured = {
  values: Record<string, string>;
  saved: NonNullable<HeldConfiguration["saved"]>;
  /** Reported only for an installation with a local Intelligence stack recorded. */
  launch?: { harness: HarnessChoice | null } | null;
  installation?: { harness: HarnessChoice | null } | null;
  /** The last update stopped before it was done, and the next Start finishes it. */
  interruptedUpdate?: boolean;
  nativeMacFreshSetup?: boolean;
  autoStart?: boolean;
  /** The local evaluation's checkpoint, when this installation has one. */
  localEval?: {
    stack: string;
    ownership: "created" | "shared";
    phase: string;
    /** OpenBot holds the key `local connect` gave it for this stack. */
    connected?: boolean;
  };
};

/** This installation is not on this app's own release, so Start upgrades it first. */
type ReleaseMove = { from: string; to: string };
type ReleaseOutcome = ReleaseMove & {
  moved: boolean;
  /** The upgrade did not happen and the previous version started again. */
  notice?: Problem | null;
};

/*
 * A later check at this launch replaces what an earlier one found, but never drops a put-back it
 * saw, or that one was due: one that ended "in use" (the person started their earlier OpenBot by
 * hand) has nothing left to say by the second check, and isn't due any more, and the move must still
 * wait for Retry rather than take that one down.
 */
function keepLaunchPutBack(
  seen: Scv1Pending | null,
  found: Scv1Pending,
): Scv1Pending {
  return {
    ...found,
    putBack: found.putBack ?? seen?.putBack ?? null,
    putBackDue: Boolean(found.putBackDue || seen?.putBackDue),
  };
}

/**
 * The one gate for every screen that chooses where OpenBot runs, from whether an earlier OpenBot is
 * here (`scv1_found` before setup here, `scv1_move_pending` within it; undefined: not in yet). An
 * earlier OpenBot found is always moved here, never kept beside this one, so the screen then offers
 * only Self-Contained, picked (`earlierOpenBot`). Until the answer is in, the screen waits on its
 * loading state rather than offer Cloud or Business.
 */
function chooserGate(answer: Scv1Pending | boolean | null | undefined) {
  return { waiting: answer === undefined, earlierOpenBot: Boolean(answer) };
}

function installationKeyFor(root: string, harness: HarnessChoice | null) {
  return JSON.stringify([
    root.trim(),
    harness?.id ?? DEFAULT_HARNESS,
    harness?.agentUrl?.trim() ?? "",
  ]);
}

/**
 * This window in front of whatever is there, for a step that is the person's next. The native side
 * activates the app, not only the window: see `bring_to_front` in main.rs. A window that could not
 * come forward is still where it was, so a failure here changes nothing.
 */
function comeForward(why: string) {
  invoke("bring_setup_to_front", { why }).catch(() => {});
}

/*
 * The window keeps the size and the place it opened with. It used to grow to fit a taller step and
 * move up to stay on screen: on Windows it grew 14 px when the sign-in card appeared, then jumped
 * 54 px up and 139 px taller on "Connect your AI". A step taller than the window scrolls inside its
 * card instead (`main > .sheet` in styles.css).
 */
/** The restart screen's words when setup found that only a Windows restart lets it carry on. */
const SETUP_NEEDS_RESTART =
  "Windows needs to restart to finish setting up the software OpenBot runs on. OpenBot opens again after you sign back in.";

/** What the window says while Windows's own servicing holds the Windows check. */
const WINDOWS_BUSY =
  "Windows is finishing an update. This can take a few minutes.";

export function App() {
  return <Setup />;
}

/** Where OpenBot runs, as the shell has it saved (`connection`). */
type Connection = {
  mode: "local" | "connected";
  address: string | null;
  /** A sign-in for that address is kept on this computer. */
  signedIn: boolean;
};

/** Said once by the shell when it put this window back: why, or `choose` to pick again. */
type ConnectionNotice = { kind: string; message: string | null };

type Launch =
  | { at: "asking" }
  /**
   * OpenBot on this computer: setup as it has always been. `choose`: the person asked from
   * Settings to choose where OpenBot runs, so the first screen shows before anything starts.
   */
  | { at: "local"; address: string; choose: boolean }
  /**
   * Signed in to a saved connection, with an OpenBot from before Self-Contained still on this
   * computer: the offer to bring it over, shown instead of opening that connection. It switches to
   * this computer (`use_this_computer`). `problem`: that switch failed. `busy`: it is under way.
   */
  | {
      at: "earlier";
      address: string;
      problem: Problem | null;
      busy: boolean;
    }
  /**
   * Signed in to an OpenBot that runs elsewhere, which the shell is opening. `offline`: that
   * OpenBot didn't answer, and the window opens it again by itself (`openSaved`).
   */
  | { at: "opening"; offline?: { host: string; problem: Problem } }
  /**
   * The move to OpenBot Cloud is done and checked, and removing OpenBot on this computer waits for
   * the person (`move_waiting_now`): the window opens on its notes until they confirm, before the
   * saved connection opens. `problem`: finishing it didn't.
   */
  | {
      at: "waiting";
      address: string;
      toConfirm: ToConfirm;
      problem: Problem | null;
      /** Opened from a launch on this computer: the move hasn't switched the app yet. */
      local?: boolean;
    }
  /**
   * Finishing the move ended it with nothing removed, and nothing of it is on record: what happened,
   * and the way back to the OpenBot the app is set to (this computer's, when `local`).
   */
  | { at: "ended"; address: string; problem: Problem; local: boolean }
  /**
   * Finishing the move removed OpenBot on this computer, and has something to say first: its notes,
   * and what it couldn't remove (`leftBehind`), as the move's own finish says them. Then the saved
   * connection opens.
   */
  | { at: "finished"; address: string; said: string[] }
  /** The first screen with that OpenBot's address, to sign in to it again or choose otherwise. */
  | {
      at: "connect";
      address: string;
      problem: Problem | null;
      reopen: boolean;
    };

/** The first wait before a saved sign-in's OpenBot is opened again, doubled each time up to the longest. */
const REOPEN_FIRST_MS = 2_000;
const REOPEN_LONGEST_MS = 30_000;

/** "openbot.example.com", with its port when it has one. */
function hostOf(address: string): string {
  try {
    return new URL(address).host || address;
  } catch {
    return address;
  }
}

/** Said while a saved sign-in's OpenBot doesn't answer, and the window opens it again by itself. */
function reconnectingLine(host: string): string {
  return `You're offline, or ${host} isn't answering. OpenBot will reconnect by itself.`;
}

type Opening = {
  /** False once the window has gone: nothing more is shown or tried. */
  alive: { current: boolean };
  setLaunch: (launch: Launch) => void;
  /** Set while a go waits: Stop reconnecting ends the wait, and no next go is made. */
  stopReconnecting: { current: (() => void) | null };
};

/**
 * OpenBot opened with the saved sign-in. While it can't be reached it is opened again, waiting
 * longer each time, until it opens, the shell says something other than that, or the person stops
 * it. Then the first screen, as before.
 */
async function openSaved(address: string, opening: Opening) {
  const { alive, setLaunch, stopReconnecting } = opening;
  const host = hostOf(address);
  let wait = REOPEN_FIRST_MS;
  for (;;) {
    let problem: Problem;
    try {
      await invoke("show_connected");
      return;
    } catch (error) {
      problem = asProblem(error);
    }
    if (!alive.current) return;
    if (problem.kind !== "unreachable") {
      setLaunch({ at: "connect", address, problem, reopen: true });
      return;
    }
    setLaunch({ at: "opening", offline: { host, problem } });
    // Half the doubling wait, the rest at random: every Desktop the outage cut off asks, not at once.
    const stopped = await waitToReopen(equalJitter(wait), stopReconnecting);
    if (!alive.current) return;
    if (stopped) {
      setLaunch({ at: "connect", address, problem, reopen: true });
      return;
    }
    wait = Math.min(wait * 2, REOPEN_LONGEST_MS);
  }
}

/** True when the person stopped reconnecting; false once it is time to try again. */
function waitToReopen(
  ms: number,
  stopReconnecting: Opening["stopReconnecting"],
): Promise<boolean> {
  return new Promise((resolve) => {
    const done = (stopped: boolean) => {
      clearTimeout(timer);
      window.removeEventListener("online", online);
      stopReconnecting.current = null;
      resolve(stopped);
    };
    // Back on a network: at once, not at the end of the wait.
    const online = () => done(false);
    const timer = setTimeout(() => done(false), ms);
    window.addEventListener("online", online);
    stopReconnecting.current = () => done(true);
  });
}

/** Where setup on this computer is: the folder chosen for it, or the default. */
function setupRoot(): Promise<string> {
  return Promise.all([
    invoke<string | null>("selected_root").catch((error: unknown) => {
      // Older shells may not implement this read. A profile refusal from this shell must stop
      // setup rather than send the renderer to its default installation.
      if (error && typeof error === "object" && "said" in error) throw error;
      return null;
    }),
    invoke<string>("default_root"),
  ]).then(([selected, fallback]) => selected || fallback);
}

/** What a previous run already wrote under `root`, or null when the shell can't say. */
function alreadyConfigured(root: string): Promise<AlreadyConfigured | null> {
  return invoke<AlreadyConfigured>("already_configured", {
    root: root.trim(),
  }).catch(() => null);
}

/**
 * Asks where OpenBot runs before anything else. On this computer, setup carries on exactly as it
 * did (`LocalSetup`). Connected to an OpenBot that runs elsewhere, none of that is mounted, so
 * nothing about an install on this computer is asked for, downloaded or started: the shell opens
 * that OpenBot, or the first screen shows its address to sign in to again.
 *
 * A saved sign-in whose OpenBot can't be reached (offline, or it isn't answering) is still a
 * sign-in. The window stays on Opening OpenBot, says so, and opens it again by itself, sooner when
 * the computer comes back online. Stop reconnecting is the way to the first screen, which offers
 * what it always has. Only the shell saying the sign-in itself ended goes there by itself.
 *
 * A shell from before this choice does not know `connection`: that is OpenBot on this computer.
 */
function Setup() {
  const [launch, setLaunch] = useState<Launch>({ at: "asking" });
  // Asked once, the development double mount included: the shell answers its notice only once.
  const asked = useRef(false);
  const alive = useRef(true);
  // Stop reconnecting: ends the wait, and the next go is not made.
  const stopReconnecting = useRef<(() => void) | null>(null);
  // Away from a saved connection with this computer picked: the setup its Continue starts may be
  // native Mac's, which asks for less disk. Read only once this computer is picked; null until the
  // read lands, so the screen shows no disk figure rather than a wrong one.
  const [nativeMacFreshSetup, setNativeMacFreshSetup] = useState<
    boolean | null
  >(null);
  /*
   * Whether an earlier OpenBot is on this computer, read once this launch and read only
   * (`scv1_found`): before a saved connection opens, or before a screen that chooses where OpenBot
   * runs (`chooserGate`). Never `scv1_move_pending`, whose launch work belongs to setup here.
   * Undefined until it is in.
   */
  const [earlier, setEarlier] = useState<boolean | undefined>(undefined);
  // Said in place of the offer when none is made (`scv1MovedToCloud`).
  const [earlierMoved, setEarlierMoved] = useState<string | null>(null);
  const earlierAsked = useRef<Promise<boolean> | null>(null);
  const askEarlier = useCallback(() => {
    earlierAsked.current ??= scv1Found().then(async (answer) => {
      const moved = answer ? null : await scv1MovedToCloud();
      if (alive.current) {
        setEarlierMoved(moved);
        setEarlier(answer);
      }
      return answer;
    });
    return earlierAsked.current;
  }, []);
  const readNativeMacFreshSetup = useCallback(() => {
    void setupRoot()
      .then(alreadyConfigured)
      .then((configured) => configured?.nativeMacFreshSetup === true)
      .catch((error) => {
        // The shell refused the read: say the stock figure.
        console.warn("setup_root", error);
        return false;
      })
      .then((native) => {
        if (alive.current) setNativeMacFreshSetup(native);
      });
  }, []);
  useEffect(() => {
    alive.current = true;
    if (!asked.current) {
      asked.current = true;
      void (async () => {
        const found = await invoke<Connection>("connection").catch(() => null);
        if (!alive.current) return;
        const address = found?.address ?? "";
        // An older shell knows neither question: OpenBot on this computer, with nothing to say.
        if (!found) {
          setLaunch({ at: "local", address, choose: false });
          return;
        }
        if (found.mode === "connected" && found.signedIn) {
          /*
           * Before the saved connection opens: opening it replaces this page. An OpenBot from
           * before Self-Contained still on this computer is never kept beside this one, so it is
           * offered to bring over instead, and the connection is not opened.
           */
          const earlierFound = await askEarlier();
          if (!alive.current) return;
          if (earlierFound) {
            setLaunch({ at: "earlier", address, problem: null, busy: false });
            return;
          }
          // A move that waits for the person opens on its notes, until they confirm.
          const waiting = await moveWaitingNow().catch((error) => {
            console.warn("move_waiting_now", error);
            return null;
          });
          if (!alive.current) return;
          if (waiting) {
            setLaunch({
              at: "waiting",
              address,
              toConfirm: waiting,
              problem: null,
            });
            return;
          }
          /*
           * The earlier OpenBot kept here after its move, opened for a look from Settings (Open earlier
           * OpenBot): OpenBot on this computer starts and shows it, while the app stays on OpenBot Cloud.
           * Otherwise OpenBot Cloud opens; Open and Remove are in Settings.
           */
          const keptOpen = await invoke<boolean>("move_kept_now").catch(
            (error) => {
              console.warn("move_kept_now", error);
              return false;
            },
          );
          if (!alive.current) return;
          if (keptOpen === true) {
            setLaunch({ at: "local", address, choose: false });
            return;
          }
          setLaunch({ at: "opening" });
          await openSaved(address, { alive, setLaunch, stopReconnecting });
          return;
        }
        /*
         * The move to OpenBot Cloud cut off before it finished (a close, a crash, a lost
         * connection): the app stays on this computer until it does, and opens on it. Signed out of
         * OpenBot Cloud, it opens on the move before the sign-in screen: signed in there, OpenBot
         * Cloud would open with the routines run nowhere until a later launch. Finishing signs in
         * when it needs to (`move_finish`), and asks the person again after it: signing in confirms
         * nothing. The move into native is asked by its own screen (`scv1_found`, `Scv1MoveRun`).
         */
        const waiting = await moveWaitingNow({ cloud: true }).catch(
          (error): ToConfirm | null => {
            console.warn("move_waiting_now", error);
            // Signed out, a record that can't be read is never taken as no move: a sign-in from
            // the sign-in screen opens OpenBot Cloud with no ask after it. The move's own check
            // reads it again, signs in when it needs to, and asks.
            return found.mode === "connected"
              ? { notes: [], key: "", checked: false }
              : null;
          },
        );
        if (!alive.current) return;
        if (waiting) {
          setLaunch({
            at: "waiting",
            address,
            toConfirm: waiting,
            problem: null,
            local: found.mode !== "connected",
          });
          return;
        }
        const notice = await invoke<ConnectionNotice | null>(
          "take_connection_notice",
        ).catch(() => null);
        if (!alive.current) return;
        if (found.mode !== "connected") {
          setLaunch({
            at: "local",
            address,
            choose: notice?.kind === "choose",
          });
          return;
        }
        setLaunch({
          at: "connect",
          address,
          // `choose` is the person asking to pick again from Settings: nothing went wrong.
          problem: notice?.message
            ? { said: notice.message, kind: notice.kind }
            : null,
          reopen: false,
        });
      })();
    }
    return () => {
      alive.current = false;
    };
  }, [askEarlier]);

  const connecting = launch.at === "connect";
  useEffect(() => {
    if (connecting)
      recordSetupEvent({ kind: "step_viewed", step: "connect_openbot" });
  }, [connecting]);
  // Signed out, a saved connection that wouldn't open, or Stop reconnecting: the choice shows, and
  // waits to hear whether an earlier OpenBot is here (`chooserGate`).
  useEffect(() => {
    if (connecting) void askEarlier();
  }, [connecting, askEarlier]);
  const gate = chooserGate(earlier);

  if (launch.at === "waiting") {
    const now = launch;
    const local = Boolean(now.local);
    const finish = async () => {
      let said: string[] = [];
      try {
        const finished = await invoke<{
          notes?: string[];
          leftBehind?: string[];
          toConfirm?: ToConfirm | null;
          removed?: boolean;
        }>("move_finish");
        if (!alive.current) return;
        if (finished.toConfirm) {
          setLaunch({ ...now, toConfirm: finished.toConfirm, problem: null });
          return;
        }
        // From this computer, only the removal finishes the move and puts the app on OpenBot Cloud.
        if (local && !finished.removed) {
          setLaunch({
            at: "ended",
            address: now.address,
            problem: { said: NO_MOVE_WAITING },
            local,
          });
          return;
        }
        said = [...(finished.notes ?? []), ...(finished.leftBehind ?? [])];
      } catch (error) {
        const problem = asProblem(error);
        // Signed out, with a record the check can't read either: the sign-in is the way on.
        if (!local && problem.kind === "session-ended") {
          setLaunch({
            at: "connect",
            address: now.address,
            problem,
            reopen: false,
          });
          return;
        }
        // Read again: a check that got no answer may offer the way back now (`wayBack`).
        const waiting = await moveWaitingNow(
          local ? { cloud: true } : {},
        ).catch(() => now.toConfirm);
        if (!alive.current) return;
        setLaunch(
          waiting === null
            ? { at: "ended", address: now.address, problem, local }
            : { ...now, toConfirm: waiting, problem },
        );
        return;
      }
      // Finished from this computer, the app is on OpenBot Cloud now: opened where it went.
      let address = now.address;
      if (now.local) {
        const found = await invoke<Connection>("connection").catch(() => null);
        if (!alive.current) return;
        address = found?.address ?? address;
      }
      if (said.length > 0) {
        setLaunch({ at: "finished", address, said });
        return;
      }
      setLaunch({ at: "opening" });
      await openSaved(address, { alive, setLaunch, stopReconnecting });
    };
    return (
      <MoveConfirm
        toConfirm={now.toConfirm}
        problem={now.problem}
        onConfirmed={() => void finish()}
      />
    );
  }
  if (launch.at === "finished") {
    const { address, said } = launch;
    const open = async () => {
      setLaunch({ at: "opening" });
      await openSaved(address, { alive, setLaunch, stopReconnecting });
    };
    return (
      <SetupPage
        heading="Your move is finished"
        footer={
          <div className="row">
            <button type="button" onClick={() => void open()}>
              Open OpenBot
            </button>
          </div>
        }
      >
        <MoveNotices said={said} />
      </SetupPage>
    );
  }
  if (launch.at === "ended") {
    const { address, problem, local } = launch;
    const back = async () => {
      if (local) {
        setLaunch({ at: "local", address, choose: false });
        return;
      }
      setLaunch({ at: "opening" });
      await openSaved(address, { alive, setLaunch, stopReconnecting });
    };
    return (
      <SetupPage heading="The move didn't finish">
        <p className="lede">{problem.said}</p>
        <p>Your Bots and their work are on this computer, just as they were.</p>
        <div className="row">
          <button type="button" onClick={() => void back()}>
            {local ? "Use OpenBot on this computer" : "Open OpenBot"}
          </button>
        </div>
      </SetupPage>
    );
  }
  if (launch.at === "local")
    return <LocalSetup address={launch.address} choose={launch.choose} />;
  if (launch.at === "earlier") {
    const { address, problem, busy } = launch;
    const bringOver = async () => {
      setLaunch({ ...launch, problem: null, busy: true });
      try {
        await invoke("use_this_computer");
      } catch (error) {
        console.warn("use_this_computer", error);
        if (alive.current)
          setLaunch({ ...launch, problem: asProblem(error), busy: false });
        return;
      }
      if (alive.current) setLaunch({ at: "local", address, choose: false });
    };
    return (
      <SetupPage heading="Your earlier OpenBot is on this computer">
        <p className="lede">
          An OpenBot from before Self-Contained is still on this computer. Bring
          it over to OpenBot (Self-Contained) here: your Bots, conversations and
          files move with it, and OpenBot runs on this computer from now on
          instead of {hostOf(address)}. OpenBot asks again each time it opens
          until it is brought over.
        </p>
        <div className="row">
          <button
            type="button"
            disabled={busy}
            onClick={() => void bringOver()}
          >
            Bring it over
          </button>
        </div>
        {problem && <Failure problem={problem} />}
      </SetupPage>
    );
  }
  if (launch.at === "connect" && !gate.waiting) {
    const { address } = launch;
    return (
      <main>
        <Welcome
          hosting="connect"
          onConnect={() => {}}
          // This computer's radio only picks it: its Continue switches (`use_this_computer`).
          switchesConnection
          onThisComputerPicked={readNativeMacFreshSetup}
          nativeMacFreshSetup={nativeMacFreshSetup}
          earlierOpenBot={gate.earlierOpenBot}
          earlierMoved={earlierMoved}
          // The saved choice goes back to this computer, then setup carries on as a first run.
          onThisComputer={async () => {
            await invoke("use_this_computer");
            setLaunch({ at: "local", address, choose: false });
          }}
          saved={{
            address,
            problem: launch.problem,
            reopen: launch.reopen
              ? () => invoke<void>("show_connected")
              : undefined,
          }}
          onInstall={() => {}}
        />
      </main>
    );
  }
  return (
    <SetupPage
      heading="Getting OpenBot ready"
      className="launch-layout"
      rail={
        <aside className="rail" aria-label="Startup">
          <Lockup />
          <h1 className="rail-title">Getting OpenBot ready</h1>
        </aside>
      }
    >
      {launch.at === "opening" && launch.offline ? (
        <>
          <StatusLine>{reconnectingLine(launch.offline.host)}</StatusLine>
          <div className="row">
            <button
              type="button"
              className="quiet"
              onClick={() => stopReconnecting.current?.()}
            >
              Stop reconnecting
            </button>
          </div>
        </>
      ) : launch.at === "opening" ? (
        <StatusLine>Opening OpenBot…</StatusLine>
      ) : (
        <p className="lede" role="status">
          Checking your saved setup…
        </p>
      )}
    </SetupPage>
  );
}

/**
 * Setup of OpenBot on this computer. `address`: an OpenBot connected to before, if any. `choose`:
 * open at the first screen, the choice of where OpenBot runs, whatever is already installed.
 */
function LocalSetup({ address, choose }: { address: string; choose: boolean }) {
  /*
   * The choice the person asked for from Settings, shown over wherever setup would have resumed:
   * nothing starts by itself while it shows. Continue with Self-hosted drops it, and setup goes on
   * as this launch would have without it; an installation that is already set up starts as it does
   * on any relaunch.
   */
  const [choosing, setChoosing] = useState<Hosting | null>(
    choose ? "this-computer" : null,
  );
  const [blocker, setBlocker] = useState<Blocker | null>(null);
  // A Windows fix made earlier that only counts once Windows has restarted, and it has not.
  const [restartPending, setRestartPending] = useState(false);
  // Said on the restart screen when setup, not a Windows feature, is what needs the restart.
  const [restartLede, setRestartLede] = useState<string | undefined>();
  const [blockerFailure, setBlockerFailure] = useState<Problem | null>(null);
  const [instruction, setInstruction] = useState("");
  const [root, setRoot] = useState("");
  const [nativeMacFreshSetup, setNativeMacFreshSetup] = useState(false);
  const [nativeAccountRoot, setNativeAccountRoot] = useState<string | null>(
    null,
  );
  const nativeAccount = nativeAccountRoot !== null;
  const [nativeLaunch, setNativeLaunch] = useState<
    | { at: "starting" }
    | { at: "ready"; openProblem?: Problem }
    | { at: "failed"; problem: Problem }
    | null
  >(null);
  const nativeStartInFlight = useRef(false);
  const nativeStartAskedFromStatus = useRef(false);
  /*
   * The OpenBot installed before (Docker or Podman), moved here by the first launch that finds it,
   * with no question (`Scv1Move`): its licence and AI carried over once this one is prepared, then
   * Start on its AI, then the move. Null once there is none, or it is done.
   */
  const [scv1, setScv1] = useState<Scv1Pending | null>(null);
  const [scv1Carried, setScv1Carried] = useState<Scv1Carried | null>(null);
  useEffect(() => {
    let alive = true;
    void scv1Pending().then((found) => {
      // This check can answer after a later one: it must not drop a put-back that one saw.
      if (alive)
        setScv1((seen) => (found ? keepLaunchPutBack(seen, found) : seen));
    });
    return () => {
      alive = false;
    };
  }, []);
  /*
   * Whether an earlier OpenBot is here, read only (`scv1_found`), for the screens that choose where
   * OpenBot runs (the first screen, and the choice asked for from Settings): they wait for it, so
   * they never offer Cloud or Business over one, and never wait on the move's own launch work.
   * Asked once per window: the same answer decides those screens, what they say, and whether the
   * move to OpenBot Cloud is offered at launch.
   */
  const [scv1Here, setScv1Here] = useState<boolean | undefined>(undefined);
  // Said in place of the offer when none is made (`scv1MovedToCloud`).
  const [scv1Moved, setScv1Moved] = useState<string | null>(null);
  const scv1HereAsked = useRef<Promise<boolean> | null>(null);
  const askScv1Here = useCallback(() => {
    scv1HereAsked.current ??= scv1Found();
    return scv1HereAsked.current;
  }, []);
  useEffect(() => {
    let alive = true;
    void askScv1Here().then(async (found) => {
      const moved = found ? null : await scv1MovedToCloud();
      if (!alive) return;
      setScv1Moved(moved);
      setScv1Here(found);
    });
    return () => {
      alive = false;
    };
  }, [askScv1Here]);
  const gate = chooserGate(scv1Here);
  const [localStack, setLocalStack] = useState<string | null>(null);
  const [localConnected, setLocalConnected] = useState(false);
  // A relaunch found a connected stack it may start.
  const [localAutoStart, setLocalAutoStart] = useState(false);
  /*
   * Which Bot and which model, as two separate answers.
   *
   * Held here rather than inside the screens so going Back does not lose what was already chosen:
   * the flow is resumable at the screen it stopped on, and a wizard that asks twice is one nobody
   * finishes. `null` means not answered yet, which is what decides the screen below.
   */
  const [harness, setHarness] = useState<HarnessChoice | null>({
    id: DEFAULT_HARNESS,
  });
  const [model, setModel] = useState<ModelChoice | null>(null);
  /*
   * The model as of the latest choice, without waiting for a render.
   *
   * Local Intelligence starts OpenBot from its own sequence, a tick after the go-ahead. A choice
   * made by a click has rendered by then; one made from an effect (a sign-in that finished and moved
   * on by itself) may not have, and Start ran with the model from before it: null.
   */
  const chosenModel = useRef(model);
  // Follows every other change to the model, once committed; a choice sets it at once (below).
  useEffect(() => {
    chosenModel.current = model;
  }, [model]);
  /** Model credentials a previous run already wrote, so the provider screen arrives filled in. */
  const [alreadyHeld, setAlreadyHeld] = useState<HeldConfiguration>({});
  // Running-screen actions that wait on the native side, said while they do.
  const [stopping, setStopping] = useState(false);
  const [showing, setShowing] = useState(false);
  /*
   * The move to OpenBot Cloud, offered to a person who never answered, or asked for from Settings.
   * Asked once per page; shown, it takes the window until the person keeps OpenBot here or moves
   * (`MoveToCloud`).
   *
   * A launch that would start OpenBot asks it first, before anything starts or updates: OpenBot
   * Cloud is the default, and a dogfooding report had three minutes of "Updating OpenBot
   * (Self-Contained)" before the question. What moves is read from the OpenBot here, so it starts
   * (and updates) only once the person picks OpenBot Cloud, under the move's own screen
   * (`moveHere`). Keep starts it as this launch would have. Otherwise it is asked where this window
   * would hand itself to the OpenBot running here.
   */
  const moveAsked = useRef<Promise<MoveOffer | null> | null>(null);
  const [moveShown, setMoveShown] = useState<MoveOffer | null>(null);
  /*
   * What a removal of the earlier OpenBot left, tried again at this launch (`scv1Leftovers`), from
   * the window's first moment. Whatever of it is still here is said before OpenBot shows, once
   * (`leftoversShown`); all of it gone says nothing.
   */
  const leftoversAsked = useRef<Promise<string[]> | null>(null);
  const [leftoversShown, setLeftoversShown] = useState<string[] | null>(null);
  useEffect(() => {
    leftoversAsked.current ??= scv1Leftovers();
  }, []);
  // The OpenBot here, when the move was offered before it started. Unset: offered over it running.
  const [moveHere, setMoveHere] = useState<MoveHere | undefined>(undefined);
  // This Start is the move's: once OpenBot is up, the move's screens stay, and it doesn't show.
  const startingForMove = useRef(false);
  // Start could not move the deployment to this app's release, and started the one it had.
  const [releaseNotice, setReleaseNotice] = useState<Problem | null>(null);
  // The back end is ready on the release it had, and its update did not finish.
  const [backEndNotice, setBackEndNotice] = useState<string | null>(null);
  const [step, setStep] = useState<SetupStep>("welcome");
  const [checkingResume, setCheckingResume] = useState(true);
  // With nothing set up yet, setup opens at the first screen anyway: it is the choice.
  useEffect(() => {
    if (!checkingResume && choosing && step === "welcome") setChoosing(null);
  }, [checkingResume, choosing, step]);
  const [steps, setSteps] = useState<Progress[]>([]);
  // When the install now running began: its row on the other screens counts from here.
  const [installSince, setInstallSince] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const savedLaunch = useRef<string | null>(null);
  // An interrupted run needs an explicit Start.
  const interruptedAtLaunch = useRef(false);
  // What stopped the last run, shown until Start runs.
  const launchNotice = useRef<Problem | null>(null);
  // A Start has run in this window: what the last quit left is no longer news.
  const startedSinceLaunch = useRef(false);
  const [refreshIntelligence, setRefreshIntelligence] = useState(false);
  const [preparation, setPreparation] = useState<{
    key: string;
    status: "preparing" | "complete" | "failed";
  } | null>(null);
  const installationKey = installationKeyFor(root, harness);
  const installationReady =
    preparation?.key === installationKey && preparation.status === "complete";
  /*
   * A first run sets Intelligence up alongside the OpenBot install, not after it: from the moment
   * the install reports the container engine ready (Intelligence runs on the same Docker, and the
   * install is what starts or installs it), or at once when the install is already done. Queued by
   * the CopilotKit account step, which runs first.
   */
  const intelligenceQueued = useRef(false);
  /** Setup's Try again on the account step, which asks that step's own check again too. */
  const [setupRetries, setSetupRetries] = useState(0);
  const engineReady = steps.some(
    (row) => row.step === "engine" && row.ok && !row.running,
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the engine or install changes.
  useEffect(() => {
    if (!intelligenceQueued.current) return;
    if (!engineReady && !installationReady) return;
    intelligenceQueued.current = false;
    local.prepare();
  }, [engineReady, installationReady]);
  const returningToInstallation = savedLaunch.current === installationKey;
  const [running, setRunning] = useState(false);
  /*
   * A Start that sent the window to OpenBot (`handover.ts`): Starting stays on screen, as it was,
   * until OpenBot's page replaces it. `returning` is the screen it was: a first run's Finishing setup
   * or a return's Starting OpenBot, decided before this Start recorded the installation as launched.
   */
  const [handingOver, setHandingOver] = useState<{ returning: boolean } | null>(
    null,
  );
  // A first run's Start is done: Finishing setup says OpenBot is ready, and waits for Open OpenBot.
  const [readyToOpen, setReadyToOpen] = useState(false);
  // Only while OpenBot is up: once it stops, there is nothing ready to open.
  useEffect(() => {
    if (!running) setReadyToOpen(false);
  }, [running]);
  const handoverHeld = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (handoverHeld.current !== null) clearTimeout(handoverHeld.current);
    },
    [],
  );
  const visibleSetupStep: SetupStep | null =
    checkingResume ||
    blockerFailure ||
    blocker ||
    running ||
    ((step === "welcome" || choosing) && gate.waiting)
      ? null
      : choosing === "connect"
        ? "connect_openbot"
        : choosing
          ? "welcome"
          : step;
  /*
   * The big downloads (`early_downloads.rs`), which download only what this computer's install
   * will need, once per run of the app, after a look at the free disk. They start once the person
   * has chosen this computer. With nothing of OpenBot on it that is Install with Self-hosted
   * picked, the first thing Install does: Self-hosted is picked to begin with, so the first screen
   * alone is no choice. Seen on a clean Windows machine: they started with the first screen, and
   * somebody who only connects to their company's OpenBot downloaded about 2 GB for nothing.
   */
  const startEarlyDownloads = useCallback(async () => {
    if (!root.trim()) return;
    await invoke("start_early_downloads", { root: root.trim() }).catch(
      () => {},
    );
  }, [root]);
  /*
   * Where the person had chosen this computer already (an installation on it, or a first install
   * whose Windows fix ended the app with a restart), the first screen starts them without a click,
   * as it always has. Not for the choice asked for from Settings: that screen starts nothing.
   */
  const onFirstScreen = visibleSetupStep === "welcome" && !choosing;
  useEffect(() => {
    // Nothing of OpenBot here and nothing chosen yet (`windowsUnchecked`): Install starts them.
    if (!onFirstScreen || windowsUnchecked.current) return;
    void startEarlyDownloads();
  }, [onFirstScreen, startEarlyDownloads]);
  const lastViewedStep = useRef<SetupStep | null>(null);
  useEffect(() => {
    if (visibleSetupStep === lastViewedStep.current) return;
    lastViewedStep.current = visibleSetupStep;
    if (visibleSetupStep !== null) {
      recordSetupEvent({ kind: "step_viewed", step: visibleSetupStep });
    }
  }, [visibleSetupStep]);
  /*
   * A failure, in both registers.
   *
   * `said` is what a person reads and `detail` is the real output, kept behind a disclosure. One
   * string could not serve both: the plain sentence alone throws away the evidence, and the raw
   * engine output alone is how "pull access denied ... may require 'docker login'" ended up as the
   * headline on a setup screen. See `problem.rs`.
   */
  const [failure, setFailure] = useState<Problem | null>(null);
  // A supervisor notice belongs to the interrupted run, not to the form being hydrated.
  const [recoveryFailure, setRecoveryFailure] = useState<Problem | null>(null);
  const recoverFromStart = useCallback((error: unknown) => {
    const problem = asProblem(error);
    setSteps((current) => settleProgress(current, problem));
    setRecoveryFailure(problem);
    if (problem.connection === "model") setStep("model");
    if (problem.connection === "intelligence") {
      setRefreshIntelligence(true);
      setStep("connect");
    }
    // Start was refused until Install runs again: an earlier app's deployment this app cannot
    // start. Install does that by itself, as the person would otherwise be told to.
    if (problem.connection === "installation") setReinstall(true);
    // Only a Windows restart fixes this one: the restart screen, not a Try again that can't work.
    if (problem.restart_windows) {
      setRestartLede(SETUP_NEEDS_RESTART);
      setRestartPending(true);
    }
  }, []);
  const [reinstall, setReinstall] = useState(false);
  // A local Intelligence stack OpenBot could not stop. Shown, but it never holds a start.
  const [intelligenceNotice, setIntelligenceNotice] = useState<Problem | null>(
    null,
  );
  const displayedFailure = failure ?? recoveryFailure ?? intelligenceNotice;
  // An older shell offered only the database. The list is exactly what a reset may remove.
  const leftoverVolumes = displayedFailure?.leftover_reset?.length
    ? displayedFailure.leftover_reset
    : displayedFailure?.database_reset
      ? [displayedFailure.database_reset]
      : [];
  const leftoverContainers = displayedFailure?.leftover_containers ?? [];
  // Held here, above the screens, so changing screens never cancels it.
  const local = useLocalSequence({
    root,
    stack: localStack,
    connected: localConnected,
    onStart: (startable) => start(chosenModel.current, startable),
    onRecorded: (stack, connected) => {
      setLocalStack(stack);
      if (connected) setLocalConnected(true);
    },
    // Start fresh after the backend was lost: nothing recorded is OpenBot's until setup records anew.
    onForgotten: () => {
      setLocalStack(null);
      setLocalConnected(false);
    },
    // And OpenBot's own software is installed again before it sets up (`installAfresh`).
    installAgain: () => installAfresh(),
  });
  /*
   * Every notice about the last quit or stop is about that run: what stopped it (`last_failure` at
   * launch, such as "OpenBot had trouble shutting down last time.") and the services it left
   * running ("When OpenBot last quit, some of its services didn't stop."). Once Start runs, they
   * go: a Start that then stops says why in its own row. Kept, they read as the reason this run
   * stopped, through Start and every Retry. Stop still asks those services to stop, and says so
   * again if they don't.
   */
  useEffect(() => {
    if (!local.running) return;
    startedSinceLaunch.current = true;
    setIntelligenceNotice(null);
    const notice = launchNotice.current;
    if (!notice) return;
    launchNotice.current = null;
    setRecoveryFailure((current) => (current === notice ? null : current));
  }, [local.running]);
  // The engine's wake found that only a Windows restart fixes OpenBot's machine: the restart
  // screen, not a Retry that can't work.
  useEffect(() => {
    if (local.problem?.restart_windows) {
      setRestartLede(SETUP_NEEDS_RESTART);
      setRestartPending(true);
    }
  }, [local.problem]);
  /*
   * Whether this Start updates OpenBot itself, asked once the back end is waited on, so the Start
   * journey counts the update from the start rather than learning of it when it begins: on Windows
   * D the time left said "About a minute", then "About 2", then "About 3". Start uses this answer.
   */
  const releaseDueAsked = useRef<{
    root: string;
    answer: Promise<ReleaseMove | null>;
  } | null>(null);
  const [releaseDue, setReleaseDue] = useState(false);
  // An update an earlier run didn't finish, which this Start finishes, and what the shell found of
  // the person's data once the version before it was back (`update:data-kept`).
  const [interruptedUpdate, setInterruptedUpdate] = useState(false);
  const [dataKept, setDataKept] = useState<DataKept | null>(null);
  useEffect(() => {
    const stop = listen<DataKept>("update:data-kept", (event) =>
      setDataKept(event.payload),
    );
    return () => {
      stop.then((unlisten) => unlisten());
    };
  }, []);
  useEffect(() => {
    const at = root.trim();
    if (!local.running || local.at !== "wait" || !at) return;
    if (releaseDueAsked.current?.root === at) return;
    const answer = invoke<ReleaseMove | null>("upgrade_due", {
      root: at,
    }).catch(() => null);
    releaseDueAsked.current = { root: at, answer };
    void answer.then((due) => setReleaseDue(Boolean(due)));
  }, [local.running, local.at, root]);
  // A recorded stack: the OpenBot app's page may offer its dashboard (intelligence_bridge.rs).
  const intelligenceOffered = localStack !== null;
  // What the shell was last told. Starts hidden, so nothing is said before a stack is recorded.
  const offeredToMenus = useRef({ root: "", offered: false });
  useEffect(() => {
    const last = offeredToMenus.current;
    if (last.offered === intelligenceOffered && last.root === root) return;
    if (!last.offered && !intelligenceOffered) return;
    offeredToMenus.current = { root, offered: intelligenceOffered };
    offerLocalIntelligence(root, intelligenceOffered).catch(() => {});
  }, [root, intelligenceOffered]);
  // Stop OpenBot was chosen in this window: nothing local starts again on its own.
  const stoppedByChoice = useRef(false);
  const credentialContext = useRef([root, model, harness, step]);
  useEffect(() => {
    const next = [root, model, harness, step];
    if (
      next.some((value, index) => value !== credentialContext.current[index])
    ) {
      credentialContext.current = next;
      setFailure(null);
    }
  }, [root, model, harness, step]);

  // Windows is busy installing an update, which holds the Windows check (`setup:windows-busy`).
  const [windowsBusy, setWindowsBusy] = useState(false);

  /*
   * What this computer needs before OpenBot can run on it, which on Windows is WSL, a Windows
   * feature or a restart: looked at, and its screen shown, which then sets about it by itself
   * (`WindowsBlocker`). Only ever for a person who has chosen this computer. Seen on a clean
   * Windows machine: this ran at launch, before the choice, and somebody who only wanted to
   * connect to their company's OpenBot had WSL turned on and a restart asked for first.
   *
   * Answers what is in the way, nothing, or that it could not tell (said on its own screen).
   */
  const checkWindows = useCallback(async (): Promise<
    Blocker | "unknown" | null
  > => {
    // The check says so while Windows's own servicing holds one of its questions: seen on Windows
    // Server 2022 after an update, the window sat on "Checking your saved setup" for minutes.
    const stopBusy = await listen("setup:windows-busy", () =>
      setWindowsBusy(true),
    ).catch(() => null);
    try {
      const found = await invoke<Blocker | null>("windows_blocker");
      setBlocker(found);
      if (found) {
        setInstruction(
          await invoke<string>("windows_blocker_instruction", {
            blocker: found,
          }),
        );
      }
      return found;
    } catch (error) {
      setBlockerFailure(asProblem(error));
      return "unknown";
    } finally {
      stopBusy?.();
      setWindowsBusy(false);
    }
  }, []);
  // Nothing of OpenBot is on this computer and the person has not chosen it yet: Install asks.
  const windowsUnchecked = useRef(false);
  const [checkingWindows, setCheckingWindows] = useState(false);
  // A launch after the restart Windows needed, with Windows ready: the install asked for goes on.
  const [installAskedFor, setInstallAskedFor] = useState(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: once per launch; `handOver` reads only refs and setters.
  useEffect(() => {
    let active = true;
    // A restart still owed comes first: a feature switched on reads as on before it runs. Only a
    // fix the person's choice of this computer led to records one.
    const restartOwed = invoke<boolean>("windows_restart_pending")
      .catch(() => false)
      .then((pending) => {
        if (pending) setRestartPending(true);
        return pending;
      });
    // Chosen in an earlier run, which what Windows needed ended: straight back to it.
    const chosenBefore = choseThisComputer();
    const windowsBefore = chosenBefore
      ? restartOwed.then((owed) => (owed ? "owed" : checkWindows()))
      : null;
    // Read once and kept apart from `last_failure`, which would hold auto-start.
    invoke<Problem | null>("last_local_eval_stop_failure")
      .then((found) => {
        // Arriving after a Start has run, it is already old news.
        if (active && found && !startedSinceLaunch.current) {
          setIntelligenceNotice(found);
        }
      })
      .catch(() => {});
    // A supervisor that stopped retrying must stay stopped when it returns to this window.
    const interruptedRun = invoke<Problem | null>("last_failure")
      .then((found) => {
        if (found) {
          interruptedAtLaunch.current = true;
          launchNotice.current = found;
          setRecoveryFailure(found);
        }
        return found;
      })
      .catch(() => null);
    Promise.all([setupRoot(), restartOwed, interruptedRun])
      .then(async ([found, owed, interrupted]) => {
        if (!active) return;
        setRoot(found);
        /*
         * Arrive filled in when a previous run already wrote these.
         *
         * The alternative is asking somebody to find a key again, and "find it again" means opening
         * a dotfile in a text editor — the exact thing this product exists not to require. Their own
         * file, read back to them on their own machine.
         */
        const configured = await alreadyConfigured(found);
        if (!active) return;
        setNativeMacFreshSetup(configured?.nativeMacFreshSetup === true);
        if (configured) {
          setAlreadyHeld({ ...configured.values, saved: configured.saved });
        }
        /*
         * Whether the person has chosen this computer: OpenBot is installed on it, or a restart
         * for it is owed, or an earlier run's Install found Windows not ready. Then Windows is
         * looked at now, as it always was. Otherwise nothing is, until Install.
         */
        const installedHere = Boolean(
          configured?.installation ||
            configured?.launch ||
            configured?.localEval,
        );
        let canResume = false;
        if (!owed) {
          if (windowsBefore || installedHere) {
            canResume = (await (windowsBefore ?? checkWindows())) === null;
            if (!active) return;
            if (canResume && chosenBefore) {
              // Windows is ready: that is over with, and the install asked for carries on.
              rememberThisComputer(false);
              if (!installedHere) setInstallAskedFor(true);
            }
          } else {
            windowsUnchecked.current = true;
            canResume = true;
          }
        }
        /*
         * Setup resumes part-way only for an installation with a local Intelligence stack recorded.
         * Anything else, including an installation an earlier app connected to a hosted
         * Intelligence, starts at the first screen. Its finished install is kept, so Install does
         * not run again for the same Bot, and nothing it saved is removed.
         */
        if (configured?.localEval) {
          setLocalStack(configured.localEval.stack);
          setLocalConnected(configured.localEval.connected === true);
        }
        const installed = configured?.localEval
          ? (configured.launch ?? configured.installation)
          : configured?.installation;
        const resumedModel =
          configured?.localEval && installed
            ? recordedModel({ ...configured.values, saved: configured.saved })
            : null;
        /*
         * Settings' Change on the AI model row stopped OpenBot to come here: open at the AI screen,
         * as this window's own Change AI connection does. Asked every load, and answered once.
         */
        const changeAiConnection = await invoke<boolean>(
          "take_ai_connection_change",
        ).catch(() => false);
        if (!active) return;
        if (installed) {
          const saved = installed.harness && currentChoice(installed.harness);
          const key = installationKeyFor(found, saved);
          setHarness(saved);
          setPreparation({ key, status: "complete" });
          if (configured?.localEval) {
            setModel(resumedModel);
            // A native build starts what it set up through its own Start (`startNative`).
            if (!REGULAR) setNativeAccountRoot(found);
            if (configured.launch) savedLaunch.current = key;
            // Said from the first screen, before the Start that finishes it asks (`upgrade_due`).
            if (configured.launch && configured.interruptedUpdate) {
              setInterruptedUpdate(true);
              setReleaseDue(true);
            }
            setStep(resumedModel && !changeAiConnection ? "connect" : "model");
          }
        }
        if (interrupted?.connection) {
          recoverFromStart(interrupted);
          return;
        }
        // A stack this app started may still be up from a previous window. Ask, rather than
        // offering to set up something that is already running.
        if (
          await invoke<boolean>("already_running", { root: found }).catch(
            () => false,
          )
        ) {
          // Up, with a move from the earlier OpenBot not finished: that goes on first.
          const unfinishedMove = await scv1Pending();
          if (!active) return;
          if (unfinishedMove) {
            setScv1((seen) => keepLaunchPutBack(seen, unfinishedMove));
            setNativeAccountRoot(found);
            setStep("connect");
            setNativeLaunch({ at: "ready" });
            return;
          }
          // Already up from a previous window: show it, rather than a screen about it.
          try {
            await handOver();
          } catch (error) {
            /*
             * Up, and needing a newer version of this app: the shell holds it as this session's
             * and does not show it. It is running, so the window says so as when Start finds the
             * same (Update OpenBot, with Show OpenBot and Stop OpenBot), never that it stopped.
             */
            if (!appTooOld(asProblem(error))) throw error;
            setRunning(true);
            recoverFromStart(error);
            return;
          }
          setRunning(true);
          return;
        }
        /*
         * Not running, with a move from the earlier OpenBot begun at an earlier launch (quit or
         * killed part-way): straight back into it, before any setup screen. Its licence and AI were
         * carried already, so the carry only names the connection again; the AI step then starts
         * on it, and the move screen runs the move again, with Retry or Start fresh if it fails.
         */
        const resumedMove = await scv1Pending();
        if (!active) return;
        if (resumedMove?.resumes) {
          const carried = await invoke<Scv1Carried>("scv1_move_carry", {
            root: resumedMove.root,
          }).catch((error) => {
            console.warn("scv1_move_carry", error);
            return null;
          });
          if (!active) return;
          if (carried && scv1Choice(carried)) {
            setScv1((seen) => keepLaunchPutBack(seen, resumedMove));
            setScv1Carried(carried);
            setNativeAccountRoot(found);
            setStep("model");
            return;
          }
        }
        /*
         * Set up and started here before, and able to start again: the move to OpenBot Cloud, when
         * it is due, is asked now, before anything starts or updates. Whether this launch then
         * starts OpenBot by itself is decided below as ever, and waits for the answer (`localAuto`).
         * Never with an earlier OpenBot here: that is moved here, so Self-Contained is the only
         * place OpenBot runs until it is.
         */
        if (
          canResume &&
          configured?.launch &&
          configured.localEval &&
          resumedModel &&
          !changeAiConnection &&
          !(await askScv1Here())
        ) {
          moveAsked.current ??= askMoveOffer(cloudEnabled());
          const offer = await moveAsked.current;
          if (!active) return;
          if (moveOffered(offer)) {
            // Once per page: from here the person keeps OpenBot here or moves.
            moveAsked.current = Promise.resolve(null);
            setMoveHere({ at: "stopped" });
            setMoveShown(offer);
          }
        }
        if (
          !active ||
          !canResume ||
          !configured?.launch ||
          !configured.localEval ||
          !resumedModel
        )
          return;
        // An interrupted run needs an explicit Start, with its saved setup still available.
        // Nor one asked to change the AI connection: the new choice is what starts it.
        if (interrupted || configured.autoStart === false || changeAiConnection)
          return;
        // Intelligence must report ready and licensed first, which only its screen asks.
        if (configured.localEval.connected) setLocalAutoStart(true);
      })
      .catch((error) => {
        if (active) recoverFromStart(error);
      })
      .finally(() => {
        if (active) setCheckingResume(false);
      });
    const stop = listen<Progress>("setup:progress", (event) => {
      // One row per step, updated in place. A step that reports twice is the same step saying
      // more, and a list that grows a line each time reads as a log rather than as progress.
      setSteps((current) => {
        const at = current.findIndex(
          (step) => step.step === event.payload.step,
        );
        if (at === -1) return [...current, event.payload];
        const next = [...current];
        next[at] = event.payload;
        return next;
      });
    });
    return () => {
      active = false;
      stop.then((unlisten) => unlisten());
    };
  }, [recoverFromStart, checkWindows, askScv1Here]);

  /** True when the installation completed. */
  async function install(nextHarness = harness): Promise<boolean> {
    if (busy || !root.trim()) return false;
    const installationKey = installationKeyFor(root, nextHarness);
    setBusy(true);
    setFailure(null);
    setRecoveryFailure(null);
    setInstallSince(Date.now());
    setSteps([
      {
        step: "engine",
        ok: true,
        running: true,
        detail: "Checking the software OpenBot needs.",
      },
    ]);
    setPreparation({ key: installationKey, status: "preparing" });
    try {
      // The Bot it installed, which is the one asked for unless the folder's release does not
      // include that one (`harness::the_release_includes`): Start then asks for what is there.
      const installed = await invoke<HarnessChoice | null | undefined>(
        "prepare_installation",
        {
          root: root.trim(),
          harness: nextHarness,
        },
      );
      setSteps((current) => settleProgress(current));
      if (installed?.id && installed.id !== nextHarness?.id) {
        setHarness(installed);
        setPreparation({
          key: installationKeyFor(root, installed),
          status: "complete",
        });
      } else {
        setPreparation({ key: installationKey, status: "complete" });
      }
      return true;
    } catch (error) {
      const problem = asProblem(error);
      setSteps((current) => settleProgress(current, problem));
      setPreparation({ key: installationKey, status: "failed" });
      setFailure(problem);
      // Only a Windows restart fixes this one: the restart screen, not a Try again that can't work.
      if (problem.restart_windows) {
        setRestartLede(SETUP_NEEDS_RESTART);
        setRestartPending(true);
      }
      // The failure is the person's to act on, wherever they went while it installed.
      comeForward("the installation failed");
      return false;
    } finally {
      setBusy(false);
    }
  }

  /*
   * Setup installs on the first screen's click, with the default Bot in the default folder: one
   * installation per computer. It needs no CopilotKit account, so it runs while the person signs
   * in; only Intelligence waits for the agreement. Once it completes, Intelligence sets up behind
   * the AI provider screen rather than after it.
   *
   * Always asked of the native side, even for an installation recorded as complete: it keeps a
   * finished install of the same Bot ("OpenBot is already installed."), but only once it has the
   * engine answering. On Windows a recorded install whose Podman had gone was skipped here, and the
   * account step waited forever for OpenBot's own machine, which nothing was making.
   */
  const localInstall = useRef<Promise<boolean> | null>(null);
  function beginLocalInstall(): Promise<boolean> {
    if (localInstall.current) return localInstall.current;
    const choice = { id: DEFAULT_HARNESS };
    setHarness(choice);
    const started = install(choice).then((ok) => {
      // A failed install is started again by the next Install, not remembered.
      if (!ok) localInstall.current = null;
      return ok;
    });
    localInstall.current = started;
    return started;
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per refused Start.
  useEffect(() => {
    // Once the refused Start has let go: Install will not begin while the window is busy.
    if (!reinstall || busy) return;
    setReinstall(false);
    // What was recorded as installed is not what this app starts, so it is installed again.
    localInstall.current = null;
    setPreparation(null);
    void installLocally(true);
  }, [reinstall, busy]);

  /*
   * Start carries on by itself after an install Start asked for, and has not started since. A Start
   * refused again then is said, rather than installing and starting round in a loop. The ref is for
   * the Start's own answer; the state is what starts it, through the same go-ahead as auto-start,
   * so the two never both start it.
   */
  const startedAfterReinstall = useRef(false);
  const [resumingStart, setResumingStart] = useState(false);

  /**
   * Shows the install until it completes, then the AI provider screen.
   *
   * `again` is the install a refused Start asked for. Nothing about the AI connection changed, so
   * one already saved is not asked for again: Start carries on with it. A saved connection that no
   * longer works is refused at Start, which sends the person to the AI screen for it.
   */
  async function installLocally(again = false) {
    // A native build installs behind its account step, which says how the install is going.
    setStep(REGULAR ? "install" : "account");
    if (!(await beginLocalInstall())) return;
    // The person was waiting on the install, and what comes next is theirs: the AI screen, or
    // Start carrying on. In front, wherever they went while it installed.
    comeForward("the installation is complete");
    setSteps([]);
    if (
      again &&
      !startedAfterReinstall.current &&
      modelCanStart(chosenModel.current)
    ) {
      startedAfterReinstall.current = true;
      setResumingStart(true);
      setStep("connect");
      return;
    }
    setStep("model");
  }

  /**
   * Starts OpenBot against a ready Intelligence.
   *
   * `started` only when OpenBot started. `deferred` when it has to be installed first: the window
   * goes to the install, and Start is asked for again after it. `failed` for anything else.
   */
  async function start(
    nextModel = model,
    intelligence: LocalStartable | null = null,
  ): Promise<StartOutcome> {
    if (!installationReady) {
      setStep("install");
      return "deferred";
    }
    // OpenBot starts only from a stack its CLI reports ready and licensed.
    if (!intelligence) {
      setStep("connect");
      return "deferred";
    }
    setBusy(true);
    setFailure(null);
    // Why the last Start stopped is not this one's: kept, it stayed under Starting OpenBot through
    // a Retry until OpenBot opened. This Start says its own reason if it stops too.
    setRecoveryFailure(null);
    setReleaseNotice(null);
    setBackEndNotice(null);
    setSteps([]);
    try {
      const startWith = {
        root: root.trim(),
        // The key `local connect` gave OpenBot is in the vault; Start takes it from there.
        apiUrl: intelligence.apiUrl,
        gatewayWsUrl: intelligence.gatewayWsUrl,
        // The whole answer from the model screen, so the Rust side decides which keys that
        // implies. Sending a bare key here is what made `ANTHROPIC_API_KEY` and a plan token
        // expressible at the same time.
        model: nextModel,
        // By id only. The image, the port and how it is dialled are facts about the harness, and
        // the window carrying them would be a second list to keep in step with the catalogue.
        harness,
      };
      // The installation runs this app's own release: one that does not is upgraded as part of
      // this Start. An upgrade that fails is undone and the version it had starts instead.
      const asked =
        releaseDueAsked.current?.root === root.trim()
          ? releaseDueAsked.current.answer
          : null;
      // Asked afresh by the next Start.
      releaseDueAsked.current = null;
      const due = await (asked ??
        invoke<ReleaseMove | null>("upgrade_due", {
          root: root.trim(),
        }).catch(() => null));
      // Headed as an update while it is one, and not by the next Start that is not.
      setReleaseDue(Boolean(due));
      let outcome: ReleaseOutcome | null = null;
      if (due) {
        outcome = await invoke<ReleaseOutcome>("upgrade_and_start", startWith);
      } else {
        await invoke("start_stack", startWith);
      }
      // Finished, or given up with its own notice: a later Start is not about it.
      if (!due || outcome?.notice) setInterruptedUpdate(false);
      const returnedTo = savedLaunch.current === installationKey;
      const noticed = Boolean(outcome?.notice || intelligence.notice);
      // Not settled when it hands over: Starting stays on screen as it was, its last row running.
      if (noticed) setSteps((current) => settleProgress(current));
      /*
       * A first run's Finishing setup stays until the person presses Open OpenBot: it holds the
       * usage-data choice, and on a Mac the stack came up about 10 seconds after the screen did,
       * too soon to read the choice or change it. A return (an update over an installation
       * included) still opens OpenBot by itself.
       */
      const waitForOpen = !returnedTo && !noticed && !startingForMove.current;
      if (waitForOpen) {
        setSteps((current) => settleProgress(current));
        setReadyToOpen(true);
      }
      setRunning(true);
      setRecoveryFailure(null);
      startedAfterReinstall.current = false;
      // Recorded first, so a later Start of this installation reads as a return, which opens
      // OpenBot the moment the stack is up.
      savedLaunch.current = installationKey;
      setStep("connect");
      setRefreshIntelligence(false);
      // An upgrade that did not happen is said on the running screen first; Show OpenBot hands over.
      // So is a back end that runs the release it had because its own update did not finish.
      if (noticed) {
        // The notice says what the rows would: it is the one thing on the screen.
        setSteps([]);
        setReleaseNotice(outcome?.notice ?? null);
        setBackEndNotice(intelligence.notice ?? null);
        if (startingForMove.current) setMoveHere({ at: "up" });
        return "started";
      }
      // Started for the move: its screens stay, and read what moves from the OpenBot now up.
      if (startingForMove.current) {
        setSteps((current) => settleProgress(current));
        setMoveHere({ at: "up" });
        return "started";
      }
      // Finishing setup shows OpenBot is ready, with Open OpenBot (`openWhenReady`).
      if (waitForOpen) return "started";
      // Straight from Starting to OpenBot, after an update as after any Start.
      return (await handOverStarted(returnedTo)) ? "opening" : "started";
    } catch (error) {
      setHandingOver(null);
      recoverFromStart(error);
      // Said on the move's screen, with Try again, and Keep carries on here as it would have.
      if (startingForMove.current)
        setMoveHere({ at: "failed", problem: asProblem(error) });
      // Refused until OpenBot is installed again, which the window now does by itself and then
      // starts. Only once: refused again straight after that install, it is a failure.
      return asProblem(error).connection === "installation" &&
        !startedAfterReinstall.current
        ? "deferred"
        : "failed";
    } finally {
      setBusy(false);
      // A Start carried on after its install has run, whatever it answered.
      setResumingStart(false);
    }
  }

  async function startNative(choice: ModelChoice) {
    if (nativeAccountRoot === null || nativeStartInFlight.current) return;
    nativeStartInFlight.current = true;
    let opensItself = false;
    try {
      if (nativeAccountRoot !== root.trim()) {
        setNativeLaunch({
          at: "failed",
          problem: {
            said: "OpenBot could not verify the selected native installation.",
          },
        });
        return;
      }
      setNativeLaunch({ at: "starting" });
      // Start says its first step as soon as it is asked: heard from here, not once its screen draws.
      nativeStartBegins();
      await invoke<void>("start_stack", {
        root: nativeAccountRoot,
        // The normal IPC requires these fields. The native launcher verifies its own endpoints.
        apiUrl: "",
        gatewayWsUrl: "",
        model: choice,
        harness: null,
      });
      // As Regular's Start: only a first run waits for Open OpenBot, and an earlier OpenBot still
      // to move shows its own screens first. Asked now: this Start may have begun before it was known.
      const returnedTo = savedLaunch.current === installationKey;
      savedLaunch.current = installationKey;
      opensItself = returnedTo && !scv1 && !(await scv1Found());
      setNativeLaunch({ at: "ready" });
    } catch (error) {
      setNativeLaunch({ at: "failed", problem: asProblem(error) });
    } finally {
      nativeStartInFlight.current = false;
      if (nativeStartAskedFromStatus.current) {
        nativeStartAskedFromStatus.current = false;
        tellStatusWindowStartIsOver(true);
      }
    }
    if (opensItself) await openNativeWhenReady();
  }

  // From Open OpenBot, which shows only once ready and is off while it opens, or a later Start.
  async function openNativeWhenReady() {
    setShowing(true);
    setNativeLaunch({ at: "ready" });
    try {
      await leaveFor(() => invoke<void>("show_openbot"));
    } catch (error) {
      setNativeLaunch({ at: "ready", openProblem: asProblem(error) });
    } finally {
      setShowing(false);
    }
  }

  /*
   * Start fresh after the backend was lost installs OpenBot's own software first, on the screen the
   * person is on, before setup and Start carry on. On box I the backend went with OpenBot's machine,
   * and the machine made again had none of OpenBot's software: Start was refused after setup, and
   * the window went back from Starting OpenBot to Installing OpenBot. Installed with the Bot this
   * installation runs, so it is still the installation the person returns to. Already there, the
   * install says so and is done at once.
   */
  const [installingAfresh, setInstallingAfresh] = useState(false);
  async function installAfresh(): Promise<boolean> {
    setInstallingAfresh(true);
    try {
      const installed = await install();
      // Install's rows are done with: Starting's come next.
      if (installed) setSteps([]);
      return installed;
    } finally {
      setInstallingAfresh(false);
    }
  }
  // Install's rows while Start fresh installs, in place of Starting's.
  const freshInstall = installingAfresh && (
    <SetupProgress
      label="Install progress"
      steps={plainInstallSteps(steps, busy, installSince)}
    />
  );

  // OpenBot's own updates. The installation follows the app: Start upgrades it to the app's release.
  const appUpdates = <CheckForUpdates />;

  /** The leftovers go first, then Start carries on: starting fresh is one choice, not two. */
  async function startFresh(volumes: string[], containers: string[]) {
    setBusy(true);
    try {
      await invoke("reset_leftover_database", {
        root: root.trim(),
        volumes,
        containers,
        confirmed: true,
      });
    } catch (error) {
      setFailure(asProblem(error));
      return;
    } finally {
      // `start` sets `busy` itself, and its early return would never clear it.
      setBusy(false);
    }
    setFailure(null);
    setRecoveryFailure(null);
    setSteps([]);
    // Start again from the step that stopped, with the stack's addresses it already has.
    local.retry();
  }

  /** The model chosen can start OpenBot: a saved one must be complete enough to use. */
  function modelCanStart(choice = model) {
    if (!choice) return false;
    if (!choice.saved) return true;
    // A saved Google sign-in can't start: Gemini takes an API key only.
    if (choice.provider === "google") return false;
    if (choice.provider === "xai" || choice.provider === "cloudflare") {
      return choice.login === "oauth" && Boolean(choice.model?.trim());
    }
    if (choice.provider === "openai-compatible") {
      // A saved endpoint with no address is one set in OpenBot's Settings: the server keeps its
      // address and key, and Start resumes it. An address given must still be one.
      const baseUrl = choice.baseUrl?.trim() ?? "";
      return (
        choice.login === "endpoint" &&
        (baseUrl === "" || isHttpEndpointUrl(baseUrl)) &&
        Boolean(choice.model?.trim())
      );
    }
    if (choice.provider !== "openai" && choice.provider !== "anthropic") {
      return false;
    }
    return choice.login === "plan" || choice.login === "api-key";
  }

  /** True when OpenBot stopped, even if the local Intelligence stack it started did not. */
  async function stopStack(): Promise<boolean> {
    try {
      await invoke("stop_stack", { root });
      setIntelligenceNotice(null);
      return true;
    } catch (error) {
      const stopped = splitStopFailure(error);
      if (stopped.openBot === null && stopped.intelligence !== null) {
        setIntelligenceNotice(intelligenceStopProblem(stopped.intelligence));
        return true;
      }
      setFailure(asProblem(error));
      return false;
    }
  }

  async function stop() {
    setBusy(true);
    setStopping(true);
    // Stopped by choice: nothing starts again on its own in this session.
    setLocalAutoStart(false);
    stoppedByChoice.current = true;
    try {
      if (await stopStack()) {
        local.reset();
        setRunning(false);
        setRecoveryFailure(null);
        setStep("connect");
        setRefreshIntelligence(false);
        // A native build starts again as it started first: its AI step, then its own Start.
        if (!REGULAR) {
          setNativeAccountRoot(root.trim());
          setNativeLaunch(null);
          setStep("model");
        }
      }
    } finally {
      setBusy(false);
      setStopping(false);
    }
  }

  /**
   * From the screen a Start was on to OpenBot: that screen stays, as it was, in place of the
   * running screen, which shows only if this page is still here once OpenBot's page had time to
   * replace it (`handover.ts`). False when the move to OpenBot Cloud is offered first, over the
   * running OpenBot.
   */
  async function handOverStarted(returnedTo: boolean): Promise<boolean> {
    setHandingOver({ returning: returnedTo });
    if (!(await handOver())) {
      setHandingOver(null);
      setSteps((current) => settleProgress(current));
      return false;
    }
    if (handoverHeld.current !== null) clearTimeout(handoverHeld.current);
    handoverHeld.current = setTimeout(() => {
      handoverHeld.current = null;
      setSteps((current) => settleProgress(current));
      setHandingOver(null);
    }, handover.holdMs);
    return true;
  }

  /**
   * Open OpenBot on a first run's Finishing setup, once OpenBot is up. Usage data is whatever the
   * checkbox above it says by then: the box saves each change as it is made. A handover that fails
   * stays on this screen, with the failure and the button to try again.
   */
  async function openWhenReady() {
    setReadyToOpen(false);
    setShowing(true);
    try {
      await handOverStarted(false);
    } catch (error) {
      setHandingOver(null);
      setReadyToOpen(true);
      setRecoveryFailure(asProblem(error));
    } finally {
      setShowing(false);
    }
  }

  async function showOpenBot() {
    setShowing(true);
    try {
      await handOver();
    } catch (error) {
      recoverFromStart(error);
    } finally {
      setShowing(false);
    }
  }

  /**
   * The window to the OpenBot running here (`show_openbot`), unless the move to OpenBot Cloud is
   * offered first: then its screens show instead, and this answers false. The shell is told whether
   * this build offers OpenBot Cloud, and says the move is due only where it does.
   *
   * Setup fades out to the window's ground first, and OpenBot's page fades up from it
   * (`leaveFor`); a `show_openbot` that fails brings setup back at once, with the failure.
   */
  async function handOver(): Promise<boolean> {
    leftoversAsked.current ??= scv1Leftovers();
    const stillHere = await leftoversAsked.current;
    if (stillHere.length > 0) {
      // Once per page: Continue hands over as ever.
      leftoversAsked.current = Promise.resolve([]);
      setLeftoversShown(stillHere);
      return false;
    }
    moveAsked.current ??= askMoveOffer(cloudEnabled());
    const offer = await moveAsked.current;
    if (moveOffered(offer)) {
      // Once per page: from here the person keeps OpenBot here or moves.
      moveAsked.current = Promise.resolve(null);
      setMoveShown(offer);
      return false;
    }
    await leaveFor(() => invoke("show_openbot"));
    return true;
  }

  /**
   * Keep OpenBot on this computer, from the move's screens: recorded by them, then shown. Offered
   * before OpenBot started, it starts as this launch would have, its update included (`localAuto`),
   * and one already starting for the move carries on and opens OpenBot as any Start does.
   */
  async function keepHere() {
    startingForMove.current = false;
    setMoveShown(null);
    setMoveHere(undefined);
    if (running) await showOpenBot();
  }

  /** OpenBot Cloud picked over an OpenBot not yet started: it starts for the move to read it. */
  function getReadyToMove() {
    startingForMove.current = true;
    setMoveHere({ at: "starting" });
    setFailure(null);
    setRecoveryFailure(null);
    setSteps([]);
    if (local.stopped) local.retry();
    else local.start();
  }

  // The start for the move stopped before OpenBot's own (the backend, or this computer): said on
  // the move's screen, as Start's own failure is.
  useEffect(() => {
    if (!startingForMove.current || !local.stopped) return;
    // A Start that failed has said why already, in its own words.
    setMoveHere((now) =>
      now?.at === "failed"
        ? now
        : {
            at: "failed",
            problem: local.problem ?? {
              said: local.blocked?.said ?? "OpenBot didn't start. Try again.",
            },
          },
    );
  }, [local.stopped, local.problem, local.blocked]);

  /*
   * Starts local Intelligence without a click: a recorded stack on a first run that was not
   * interrupted, or a connected one on relaunch with auto-start on. Never after Stop OpenBot. And a
   * Start that waited for the install it asked for, which is carrying on, not starting anew.
   */
  const autoStart =
    !checkingResume &&
    !running &&
    !choosing &&
    // The move to OpenBot Cloud is answered first: nothing starts by itself while it is asked.
    !moveShown &&
    step === "connect" &&
    modelCanStart() &&
    (resumingStart ||
      (!stoppedByChoice.current &&
        (returningToInstallation
          ? !refreshIntelligence && localAutoStart
          : !interruptedAtLaunch.current)));
  const localAuto = REGULAR && !nativeAccount && autoStart;
  // biome-ignore lint/correctness/useExhaustiveDependencies: when it turns on, or a Start resumes.
  useEffect(() => {
    if (localAuto) local.start();
  }, [localAuto, resumingStart]);
  // A native build relaunched over what it set up starts the same way, through its own Start. A
  // first run starts from its AI step's choice (`onChoose`), not from here as well.
  const nativeAuto =
    !REGULAR &&
    nativeAccount &&
    nativeLaunch === null &&
    returningToInstallation &&
    autoStart;
  // biome-ignore lint/correctness/useExhaustiveDependencies: when it turns on.
  useEffect(() => {
    if (nativeAuto && model) void startNative(model);
  }, [nativeAuto]);

  /*
   * Start in the Status window once OpenBot has stopped (`start_openbot_from_status`): this
   * window's own Start OpenBot, so there is one Start. Before, the Status window offered no Start
   * for the app, and its services' Start brought up only the services. Stop sends this window
   * back to setup, so an ask can come while the page loads: it is taken once the saved setup is
   * read. One that comes later is said (`setup:start`), and taken then. Either way, once.
   */
  const [startAsked, setStartAsked] = useState(false);
  const settled = !checkingResume && !checkingWindows;
  useEffect(() => {
    if (!settled) return;
    let active = true;
    const take = () =>
      invoke<boolean>("take_start_asked")
        .then((asked) => {
          if (active && asked) setStartAsked(true);
        })
        .catch(() => {});
    // Listening first, then taking: an ask between the two is taken either way.
    const stop = listen("setup:start", () => void take()).then((unlisten) => {
      void take();
      return unlisten;
    });
    return () => {
      active = false;
      void stop.then((unlisten) => unlisten());
    };
  }, [settled]);
  // Where this window offers Start OpenBot itself. Anywhere else the ask is spent, and the window,
  // now in front, says what comes first.
  const startOnOffer =
    !running &&
    !choosing &&
    !moveShown &&
    !blocker &&
    !blockerFailure &&
    !restartPending &&
    !busy &&
    !installingAfresh &&
    step === "connect" &&
    !local.running &&
    local.at === null &&
    modelCanStart();
  // A Start the Status window asked for, until OpenBot's own start takes over or it stops first.
  const startedForStatus = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per ask, whatever the window shows by then.
  useEffect(() => {
    if (!startAsked) return;
    setStartAsked(false);
    if (nativeAccount) {
      if (nativeStartInFlight.current) {
        nativeStartAskedFromStatus.current = true;
        return;
      }
      // The Status window offers Start only once the services have stopped, so a ready screen is
      // out of date: it starts them again, as a failed one does.
      if (
        startOnOffer &&
        (nativeLaunch?.at === "failed" ||
          (nativeLaunch?.at === "ready" && !showing)) &&
        model
      ) {
        nativeStartAskedFromStatus.current = true;
        void startNative(model);
        return;
      }
      tellStatusWindowStartIsOver(true);
      return;
    } else if (startOnOffer) {
      startedForStatus.current = true;
      local.start();
      return;
    }
    // Spent: the Status window, saying Starting OpenBot…, is told no start is coming.
    tellStatusWindowStartIsOver();
  }, [startAsked]);
  useEffect(() => {
    if (!startedForStatus.current) return;
    if (local.stopped) {
      startedForStatus.current = false;
      tellStatusWindowStartIsOver();
    } else if (running) {
      startedForStatus.current = false;
    }
  }, [local.stopped, running]);

  // The person closed macOS's password prompt: whichever screen they are on says so, with Try
  // again, and Install waits for it. See `install::GoAhead`.
  // A native build runs no Podman machine, so it never asks.
  const goAhead = REGULAR ? goAheadNow(steps) : null;
  // On a Mac whose own Podman OpenBot can't use: the offer to pause it while OpenBot runs, on
  // whichever screen the person is on, with the button that says yes. See `own_machine`.
  const pauseOffer = REGULAR ? pauseOfferNow(steps) : null;
  const pauseCard = REGULAR && pauseOffer && (
    <PausePodman key={pauseOffer} offer={pauseOffer} />
  );

  /*
   * What is installing behind a screen that asks the person for something else, as one row: the
   * account step and the AI step. It says what OpenBot is doing, how far along it is and for how
   * long, so the screen never looks stuck while minutes of install go on behind it.
   */
  // The downloads the first screen started, which the background row shows while they run.
  const earlyDownloads = useEarlyDownloads();
  const behind = (said: { waitingFor?: string; done?: string }) =>
    installingBehind({
      steps,
      installing: preparation?.status === "preparing",
      installed: installationReady,
      since: installSince,
      backEnd: local,
      early: earlyDownload(earlyDownloads),
      ...said,
    });

  /** The first screen's Install, once this computer is ready for it. */
  function installHere() {
    // The default Bot, recorded as a choice of it would be.
    recordSetupEvent(harnessChoiceEvent(DEFAULT_HARNESS));
    // Chosen on the first screen in this version: the move to OpenBot Cloud is never offered.
    // Best effort, and never in the install's way: an older shell has no such command.
    invoke("keep_self_contained").catch(() => {});
    // The account is the first screen; OpenBot installs behind it meanwhile.
    setStep("account");
    void beginLocalInstall();
  }

  /*
   * Install, with Self-hosted chosen: the person has chosen this computer. Where nothing of
   * OpenBot was on it, this is the first look at what Windows needs. Ready, the install begins.
   * Not ready, its screen shows and sets about it, as it did at launch before there was a choice.
   * What OpenBot can fix itself costs a restart that ends the app, so that the person chose this
   * computer is kept for the launch after it (`thisComputer.ts`).
   */
  async function chooseThisComputer() {
    if (!windowsUnchecked.current) {
      installHere();
      return;
    }
    setCheckingWindows(true);
    try {
      const found = await checkWindows();
      windowsUnchecked.current = false;
      if (found === null) installHere();
      else if (found !== "unknown" && fixesItself(found))
        rememberThisComputer(true);
    } finally {
      setCheckingWindows(false);
    }
  }

  // The install a launch found asked for, once Windows was ready: on with it, as Install does,
  // unless the disk is too full, which the first screen says.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the launch has finished.
  useEffect(() => {
    if (!installAskedFor || checkingResume || running || !root.trim()) return;
    setInstallAskedFor(false);
    if (step !== "welcome") return;
    void earlyDownloadsMeasured().then((now) => {
      if (now?.state !== "short") installHere();
    });
  }, [installAskedFor, checkingResume, running, root]);

  // The earlier OpenBot's AI, carried over: Start on it at the AI step, with nothing to ask, as a
  // choice made there starts it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the AI step comes up.
  useEffect(() => {
    // Parts of this OpenBot from before still run: nothing starts until a Retry finds them gone.
    if (
      !scv1 ||
      scv1.blocked ||
      !nativeAccount ||
      step !== "model" ||
      nativeLaunch
    )
      return;
    const choice = scv1Choice(scv1Carried);
    if (!choice) return;
    // With the choice, so an endpoint last set in Regular's app, which the server keeps, records
    // no new choice over it (`ai_connection::resumes_kept_endpoint`).
    const recorded = invoke("record_ai_connection_chosen", {
      root: root.trim(),
      model: choice,
    }).catch((error) => console.warn("record_ai_connection_chosen", error));
    chosenModel.current = choice;
    setModel(choice);
    // The native Start screen while the choice is recorded, as the AI step's own choice shows it.
    setNativeLaunch({ at: "starting" });
    setStep("connect");
    void recorded.then(() => startNative(choice));
  }, [scv1, nativeAccount, step, scv1Carried]);

  // Quit outranks every screen: the app is closing, whatever was on it.
  const quitting = useQuitStatus(false);
  if (quitting) return <ShuttingDown status={quitting} />;

  // Parts of this OpenBot from before still run: nothing of either OpenBot starts until they're gone.
  if (scv1?.blocked)
    return (
      <Scv1Blocked
        said={scv1.blocked}
        onRetry={() =>
          void scv1Pending().then((found) =>
            setScv1((seen) => (found ? keepLaunchPutBack(seen, found) : null)),
          )
        }
      />
    );

  if (leftoversShown)
    return (
      <Scv1LeftoversResult
        lines={leftoversShown}
        onContinue={() => {
          setLeftoversShown(null);
          void showOpenBot();
        }}
      />
    );

  if (moveShown)
    return (
      <main>
        <MoveToCloud
          offer={moveShown}
          onKeep={keepHere}
          here={moveHere}
          onGetReady={getReadyToMove}
        />
      </main>
    );

  // Nothing else on this screen can be done until the machine allows it, so nothing else is shown.
  if (blockerFailure) {
    return (
      <SetupPage heading="OpenBot could not check Windows setup">
        <Failure problem={blockerFailure} />
      </SetupPage>
    );
  }

  if (restartPending) return <WindowsRestart lede={restartLede} />;

  if (blocker) {
    return (
      <WindowsBlocker
        blocker={blocker}
        instruction={instruction}
        onRestartNeeded={() => setRestartPending(true)}
      />
    );
  }

  // The first screen waits to hear whether an earlier OpenBot is here: it offers less when one is.
  const awaitingScv1 =
    !running && (step === "welcome" || Boolean(choosing)) && gate.waiting;
  if (checkingResume || checkingWindows || awaitingScv1) {
    return (
      <SetupPage heading="Getting OpenBot ready">
        <p className="lede" role="status">
          {windowsBusy
            ? WINDOWS_BUSY
            : checkingWindows
              ? "Checking this computer…"
              : "Checking your saved setup…"}
        </p>
        <SetupProgress steps={steps} />
      </SetupPage>
    );
  }

  /*
   * Skipped entirely when a stack is already up: somebody returning to a running OpenBot is not
   * setting one up.
   */
  if (!running && choosing && step !== "welcome") {
    // Asked for from Settings, over a setup that would have resumed further on.
    return (
      <main>
        <Welcome
          hosting={choosing}
          onConnect={() => setChoosing("connect")}
          onThisComputer={() => setChoosing("this-computer")}
          saved={{ address }}
          resumes
          nativeMacFreshSetup={nativeMacFreshSetup}
          earlierOpenBot={gate.earlierOpenBot}
          earlierMoved={scv1Moved}
          onInstall={() => setChoosing(null)}
        />
      </main>
    );
  }

  if (!running && (step === "welcome" || step === "connect_openbot")) {
    return (
      <main>
        <Welcome
          // The same screen with the other choice picked: an OpenBot that runs elsewhere.
          hosting={step === "welcome" ? "this-computer" : "connect"}
          onConnect={() => setStep("connect_openbot")}
          onThisComputer={() => setStep("welcome")}
          saved={{ address }}
          nativeMacFreshSetup={nativeMacFreshSetup}
          startDownloads={startEarlyDownloads}
          onInstall={() => void chooseThisComputer()}
          failure={displayedFailure && <Failure problem={displayedFailure} />}
          earlierOpenBot={gate.earlierOpenBot}
          earlierMoved={scv1Moved}
        />
      </main>
    );
  }

  if (REGULAR && !running && step === "install") {
    const installRows = plainInstallSteps(
      steps,
      busy,
      installSince,
      !local.stopped && local.running ? local.download : null,
    );
    return (
      <main>
        <SetupRail>
          <Sections at="Install" />
        </SetupRail>
        <div className="sheet setup-layout page-first install-layout">
          <div className="setup-header-block">
            <h1>
              {installationReady
                ? "Installation complete"
                : "Installing OpenBot"}
            </h1>
            <p className="lede">
              {installationReady
                ? "OpenBot’s local software is ready. Next, connect your AI."
                : INSTALL_BLURB}
            </p>
          </div>
          <div className="setup-body">
            <div className="setup-content">
              {/* Intelligence sets itself up alongside, once the install has Docker answering. Its
              download is the list's third step, once the second is done. */}
              <SetupProgress steps={installRows} presentation="focus" />
              {/* macOS's password prompt: Continue before it comes up, Try again once closed. */}
              {goAhead && <PodmanGoAhead goAhead={goAhead} />}
              {pauseCard}
              <LocalStatus sequence={local} download={false} />
              {/* The first screen's downloads, until a row of Install's own shows the one it waits on. */}
              {!steps.some((row) => row.running && row.downloads) && (
                // Install's running row is the step's own wait: the line beside it is still.
                <EarlyDownloadsLine quiet={installRows.some(spins)} />
              )}
              {displayedFailure && <Failure problem={displayedFailure} />}
            </div>
          </div>
          <div className="setup-footer">
            {!busy && (
              <div className="row">
                <button
                  type="button"
                  className="quiet"
                  onClick={() => setStep("welcome")}
                >
                  Back
                </button>
                {installationReady ? (
                  <button
                    type="button"
                    onClick={() => {
                      setSteps([]);
                      setStep("model");
                    }}
                  >
                    Continue to sign in
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={!root.trim()}
                    onClick={() => installLocally()}
                  >
                    {preparation?.status === "failed"
                      ? "Retry installation"
                      : "Install OpenBot"}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>
      </main>
    );
  }

  /*
   * A first run signs in to CopilotKit and accepts the evaluation agreement as a step of its own,
   * before anything licensed is set up. Intelligence then sets itself up behind the AI provider
   * screen, with the version accepted here.
   */
  if (!running && step === "account") {
    // A native shell always answers with its own licence step, so a native build never shows this.
    const legacyAccount = REGULAR && (
      <main>
        <CopilotKitAccount
          root={root.trim()}
          // Install runs behind this step. When it opens Docker Desktop, this step says so, and
          // while the account check waits on the engine, it says what Install is doing about it.
          handOff={handOffNow(steps)}
          engine={engineNow(steps)}
          // Once signed in, the step explains the password prompt Install waits to raise.
          goAhead={goAhead}
          // The engine answering and new enough: until then an engine refusal waits for Install.
          engineSettled={engineReady || installationReady}
          engineUpdating={steps.some(
            (row) => row.step === "engine" && row.running && row.updating,
          )}
          retried={setupRetries}
          // The offer to pause the person's own Podman, said on this step while it waits.
          pauseOffer={pauseOffer}
          // No slot once the install has failed: its failure is in the card, and nothing will
          // come into the slot until the person starts it again.
          // The step says what the rest of the install waits on: it knows whether the person is
          // signed in.
          behind={
            preparation?.status === "failed"
              ? undefined
              : (waitingFor) => behind({ waitingFor })
          }
          onDone={(acceptedVersion) => {
            if (acceptedVersion) local.acceptTerms(acceptedVersion);
            // Intelligence sets itself up once the install has Docker answering; see above. The
            // install may have got there during sign-in, and that change has already been seen.
            if (engineReady || installationReady) local.prepare();
            else intelligenceQueued.current = true;
            if (installationReady) {
              setSteps([]);
              setStep("model");
            } else void installLocally();
          }}
          failure={
            displayedFailure && (
              <Failure
                problem={displayedFailure}
                // The install behind this step failed: Try again runs it again, its check of the
                // software OpenBot runs on and any update or restart included. Nothing else on this
                // step would, and the account check waits on that software meanwhile.
                onRetry={
                  failure && preparation?.status === "failed"
                    ? () => {
                        setSetupRetries((count) => count + 1);
                        void beginLocalInstall();
                      }
                    : undefined
                }
              />
            )
          }
        />
      </main>
    );
    const nativeContinue = () => {
      setNativeAccountRoot(root.trim());
      setSteps([]);
      setStep("model");
    };
    // The earlier OpenBot's licence and AI come over before the account step, which then passes
    // by itself; until this one is prepared, there is nowhere to put them.
    if (scv1 && !scv1Carried && preparation?.status !== "failed") {
      return preparation?.status === "complete" ? (
        <Scv1Carry root={scv1.root} onDone={setScv1Carried} />
      ) : (
        <SetupPage heading="Bringing over your earlier OpenBot">
          <SetupProgress steps={steps} />
        </SetupPage>
      );
    }
    // Native Self-Contained signs in for its evaluation licence as Regular does.
    return (
      <NativeEvaluationAccount
        root={root.trim()}
        preparation={preparation?.status}
        failure={displayedFailure}
        onRetry={() => void beginLocalInstall()}
        onContinue={nativeContinue}
        legacy={legacyAccount}
      />
    );
  }

  if (!running && step === "model") {
    return (
      <main>
        <ProviderPicker
          held={alreadyHeld}
          root={root}
          chosen={model}
          returning={returningToInstallation}
          // Back from a native Start that failed on this connection, as on a refused saved key.
          revealKey={nativeLaunch?.at === "failed"}
          connectionFailed={
            nativeLaunch?.at === "failed" &&
            nativeLaunch.problem.connection === "model"
          }
          busy={busy}
          // Regular's local Intelligence, which a native build has not got.
          status={
            REGULAR &&
            (returningToInstallation ? (
              <LocalStatus sequence={local} />
            ) : (
              <LocalStatus sequence={local} download={false} />
            ))
          }
          background={
            returningToInstallation ? undefined : (
              <BehindRow
                row={behind({
                  done: "OpenBot starts as soon as you connect your AI.",
                })}
              />
            )
          }
          onInstallRequired={(problem, choice) => {
            // The record is from an earlier run. Install again, keeping the provider chosen.
            localInstall.current = null;
            setPreparation(null);
            setSteps([]);
            setModel(choice);
            setRecoveryFailure(problem);
            setStep(REGULAR ? "install" : "account");
          }}
          onChoose={(choice) => {
            recordSetupEvent(modelChoiceEvent(choice));
            // A choice made here wins over one made in the app since: OpenBot's server imports it
            // at its next start, native or not. Recording it changes nothing else about this
            // Start, so a failure is only logged. Desktop records nothing for the endpoint set in
            // OpenBot's Settings, resumed with no address: that is the app's own choice, kept by
            // the server, and nothing new was chosen here. Desktop decides that by its one rule
            // (`ai_connection::resumes_kept_endpoint`), so it is given the choice, without its
            // key or sign-in: only what that rule reads.
            const recorded: Promise<unknown> = invoke(
              "record_ai_connection_chosen",
              {
                root: root.trim(),
                model: {
                  provider: choice.provider,
                  login: choice.login,
                  baseUrl: choice.baseUrl,
                  model: choice.model,
                  saved: choice.saved,
                },
              },
            ).catch((error) =>
              console.warn("record_ai_connection_chosen", error),
            );
            if (nativeAccount) {
              chosenModel.current = choice;
              setModel(choice);
              // Native starts its server at once, so it starts once the choice is recorded. Its
              // Start screen shows meanwhile: without it, Regular's connect screen did, with
              // Regular's own actions, for as long as the record took.
              setNativeLaunch({ at: "starting" });
              setStep("connect");
              void recorded.then(() => startNative(choice));
              return;
            }
            chosenModel.current = choice;
            setModel(choice);
            // The go-ahead: OpenBot starts once Intelligence is ready, wherever it has got to.
            setSteps([]);
            setStep("connect");
            local.start();
            // A Start the previous model was refused at stopped there: try it again with this one.
            if (local.stopped && local.at === "start") local.retry();
          }}
          // A first run has nothing behind this screen to go back to.
          onBack={
            returningToInstallation
              ? () => {
                  setSteps([]);
                  setStep("connect");
                }
              : undefined
          }
          failure={displayedFailure && <Failure problem={displayedFailure} />}
          // A failure from the provider tried before is not about the one chosen now.
          onProviderChange={() => {
            setFailure(null);
            setRecoveryFailure(null);
          }}
        />
      </main>
    );
  }

  if (
    nativeAccount &&
    step === "connect" &&
    nativeLaunch?.at === "ready" &&
    scv1
  )
    return (
      <Scv1MoveRun
        root={scv1.root}
        starting={steps}
        putBack={scv1.putBack}
        putBackDue={scv1.putBackDue}
        onDone={() => {
          setSteps([]);
          setScv1(null);
        }}
      />
    );
  if (nativeAccount && step === "connect" && nativeLaunch) {
    return (
      <SetupPage
        heading="Finishing setup"
        footer={
          <>
            <UsageDataChoice />
            {nativeLaunch.at === "ready" && (
              <div className="row">
                <button
                  type="button"
                  onClick={openNativeWhenReady}
                  disabled={showing}
                >
                  Open OpenBot
                </button>
              </div>
            )}
          </>
        }
      >
        {nativeLaunch.at === "starting" && (
          <NativeStartSteps waiting="Starting the local services…" />
        )}
        {nativeLaunch.at === "ready" && (
          <>
            <StatusLine working={false}>
              OpenBot’s local services are running.
            </StatusLine>
            {nativeLaunch.openProblem && (
              <InlineFailure problem={nativeLaunch.openProblem} />
            )}
          </>
        )}
        {nativeLaunch.at === "failed" && (
          <>
            {/* A failure on the AI connection in OpenBot's own neutral words. It can be the
                provider's refusal, whose answer can hold part of the key, or a saved credential
                that couldn't be read, and nothing here tells them apart: neither the answer nor
                its details are shown. */}
            <InlineFailure
              problem={
                nativeLaunch.problem.connection === "model"
                  ? {
                      said: "OpenBot couldn't use your saved AI connection. Select Back to check it, then try again.",
                    }
                  : nativeLaunch.problem
              }
            />
            <EarlierVersion>
              {model && (
                <button type="button" onClick={() => void startNative(model)}>
                  Retry
                </button>
              )}
              <button
                type="button"
                className="quiet"
                onClick={() => setStep("model")}
              >
                Back
              </button>
            </EarlierVersion>
          </>
        )}
      </SetupPage>
    );
  }

  const localStarting = local.running;
  // Start is moving the deployment to this app's release: said while it runs, which can be minutes.
  const updating = busy
    ? [...steps]
        .reverse()
        .find(
          (row) =>
            (row.step === "release" || row.step === "update-images") &&
            row.running,
        )
    : undefined;
  // One row while it updates, with its download's bar once there is one: "Installing OpenBot" sat
  // unchanged for minutes while the update's software downloaded. Not while the Start journey
  // shows, whose one bar counts the update too (`StartJourney`).
  const updatingLine = updating && !(local.running && !local.stopped) && (
    <SetupProgress
      label="Update progress"
      steps={[
        {
          step: "Updating OpenBot",
          ok: true,
          running: true,
          detail: updating.detail,
          unpacking: "Unpacking the update",
          downloads: steps.find((row) => row.step === "images" && row.running)
            ?.downloads,
        },
      ]}
    />
  );
  // Docker Desktop opened, or the engine machine started, before the back end starts, as after a
  // restart: said under the rows.
  const handOff = engineNow(steps);

  // Handing over to OpenBot, or a first run's Finishing setup waiting for Open OpenBot: the screen
  // Start was on, as it was, in place of the running screen.
  const starting = !running || handingOver !== null || readyToOpen;
  const returning = readyToOpen
    ? false
    : (handingOver?.returning ?? returningToInstallation);
  /*
   * Start keeps the native problem; the sequence otherwise only knows that Start failed. On every
   * screen Start runs on, it is shown once, as the sequence's own failure beside its Retry: its
   * card says why and holds the logs. The returning screen showed it twice before, once as a row
   * that said "OpenBot did not start." with Retry and the logs, and again in a card with the logs
   * a second time. Leftover data is a choice offered on its own, not this failure.
   */
  const startFailure =
    !freshInstall &&
    displayedFailure === recoveryFailure &&
    leftoverVolumes.length === 0
      ? startFailed(local, recoveryFailure)
      : null;

  if (REGULAR && starting && returning && !refreshIntelligence) {
    // A Start that moves the installation to this app's release is an update, and says so:
    // "Starting OpenBot" over "Updating OpenBot..." read as if nothing were updated. It says why
    // the real update stages replace setup navigation while the operation runs.
    const updatingSelf = localStarting && releaseDue && !installingAfresh;
    /*
     * An update this computer has no room for, OpenBot's own or the back end's: what it needs is
     * the one thing to read, so it is the heading and the sentence under it, with Retry beside it.
     * On Windows the sentence sat at the foot of the window in a "That didn't finish" box, under
     * "OpenBot is stopped" and a row that said "OpenBot did not start.", with the logs twice.
     */
    const roomShort =
      localStarting || installingAfresh
        ? null
        : updateRoomShort(
            displayedFailure?.shortfall,
            local.stopped ? local.blocked?.shortfall : undefined,
          );
    /*
     * The release on this computer needs a newer version of this app, so Start did not start it
     * (`deployment_release::start_problem`). Nothing failed and nothing is stopped for good: the
     * heading says what to do, and the card under it says why and offers this app's update. No
     * failed row, Retry, logs or Repair, which would each say something broke.
     */
    const appBehind =
      !localStarting && !installingAfresh && appTooOld(displayedFailure);
    /*
     * Every screen here is the app's shell: the sidebar names the task and holds its stages, and
     * the page holds what is happening now. While it runs, the page is the operation and the task
     * is the heading. Once it stops, the page leads with what stopped and what to do, and the
     * sidebar says it is stopped over its stages.
     */
    const operating = localStarting || installingAfresh;
    /*
     * OpenBot's own database keeps crashing, so the update held back before anything ran
     * (`upgrade::unhealthy_problem`, read from its `repair_database` marker). A screen of its own,
     * as for room: the heading says what is wrong, one line says what Repair does, and Repair is
     * the one action, which starts OpenBot again once it has repaired, running the update. Seen on
     * a Mac: it sat under "OpenBot is stopped / ready to reopen" with a Failed row and its own
     * Retry, the logs twice, and Repair installation beside Repair database.
     */
    const crashing =
      !operating && !appBehind && displayedFailure?.repair_database
        ? displayedFailure
        : null;
    /*
     * A failed Start that says why (`startFailure`), not about room or the database: its card is
     * the page, with its Retry and the logs, under a heading that says OpenBot didn't start. Room
     * and the database say it their own way, above.
     */
    const failed =
      !operating && !roomShort && !crashing && !appBehind ? startFailure : null;
    /*
     * Where OpenBot stands, read once for the sidebar's title and the page's heading alike. Seen on
     * a Mac at Gate A: the sidebar kept the task's name, "Starting OpenBot", over a page that said
     * "OpenBot is stopped", so the window said two things at once. An update that held back says
     * so, and a Start that failed says that.
     */
    const phase = updatingSelf
      ? "Updating OpenBot"
      : operating
        ? "Starting OpenBot"
        : roomShort || crashing
          ? "OpenBot didn't update"
          : failed
            ? "OpenBot didn't start"
            : "OpenBot is stopped";
    // A database to repair waits on the person, and its stage says so: nothing on the page failed.
    const stages = local.steps
      .filter((row) => !row.note && !row.pending)
      .map((row) =>
        crashing && !row.ok ? { ...row, ok: true, waiting: true } : row,
      );
    return (
      <SetupPage
        className={`restart-layout ${operating ? "update-layout" : "returning-layout"}`}
        headed={!operating}
        rail={
          <TaskRail
            task={phase}
            headed={operating}
            label={updatingSelf ? "Update progress" : "OpenBot progress"}
            stagesLabel={updatingSelf ? "Update stages" : "Stages"}
            steps={stages}
          />
        }
        heading={
          operating
            ? phase
            : appBehind
              ? forSecurity(displayedFailure) && displayedFailure
                ? displayedFailure.said
                : "Update OpenBot"
              : roomShort
                ? ROOM_HEADING
                : crashing
                  ? DATABASE_CRASHING_HEADING
                  : phase
        }
        lede={
          !appBehind &&
          (localStarting || installingAfresh
            ? // No time of its own: the card under it says how long is left, from how long each
              // part takes. "This usually takes a minute or two" sat over "About 3 minutes left"
              // on Windows G, and the start took four. It says everything runs here, so the wait has a
              // reason, in the setup screens' plain words: never "backend" (`TECHNICAL` in the tests).
              "Everything OpenBot needs runs on your computer. OpenBot opens by itself when it's ready."
            : roomShort
              ? resourcesShortSaid(roomShort)
              : crashing
                ? databaseCrashingSaid(crashing)
                : // Only while nothing stopped it: over a failure, the card under it says why.
                  !displayedFailure &&
                  !local.stopped &&
                  "Your installation and saved connections are ready to reopen.")
        }
      >
        {roomShort && (
          <div className="row room-retry">
            <button type="button" disabled={busy} onClick={local.retry}>
              Retry
            </button>
          </div>
        )}
        {/* Repair, then the start it held back (`local.retry`), which runs the update. Remounted
            each time the screen comes back, so a database that crashes again offers it again. */}
        {crashing && (
          <div className="stop-action">
            <RepairDatabase explained={false} onRepaired={local.retry} />
          </div>
        )}
        {crashing && <TroubleshootingLogs problem={crashing} />}
        {freshInstall || appBehind || Boolean(crashing) || (
          <LocalIntelligence
            sequence={failed ? { ...local, problem: failed } : local}
            presentation="rail"
            offerStart
            handOff={handOff}
            open={steps}
            releaseDue={releaseDue}
            interrupted={interruptedUpdate ? { dataKept } : null}
            room={
              roomShort
                ? {
                    reason: ROOM_REASON,
                    logs: displayedFailure ?? {
                      said: resourcesShortSaid(roomShort),
                    },
                  }
                : null
            }
          />
        )}
        {goAhead && <PodmanGoAhead goAhead={goAhead} />}
        {pauseCard}
        {updatingLine}
        {/* A failed Start's card is the sequence's own, above, with its Retry. */}
        {displayedFailure &&
          !roomShort &&
          !crashing &&
          !failed &&
          (appBehind ? (
            <AppTooOld problem={displayedFailure} headed={false} />
          ) : (
            <Failure problem={displayedFailure} />
          ))}

        {/* While a local step runs, its Cancel is the only control. A database to repair has
            Repair as its one action. */}
        {!localStarting && !installingAfresh && !crashing && (
          <>
            <div className="row">
              <button
                type="button"
                className="quiet"
                disabled={busy}
                onClick={() => setStep("model")}
              >
                Change AI connection
              </button>
              {/* Room is what is short: a repair installs again, and needs room too. And a
                  release that needs a newer app is not broken: a repair lays the same one out. */}
              {displayedFailure && !roomShort && !appBehind && (
                <button
                  type="button"
                  className="quiet"
                  disabled={busy}
                  onClick={() => install()}
                >
                  Repair installation
                </button>
              )}
            </div>
            {appUpdates}
            <details>
              <summary>Installation options</summary>
              <button
                type="button"
                className="quiet"
                disabled={busy}
                onClick={() => {
                  setPreparation(null);
                  setSteps([]);
                  setStep("install");
                }}
              >
                Change installation
              </button>
            </details>
          </>
        )}
      </SetupPage>
    );
  }

  /*
   * The Start step: Intelligence's rows, and OpenBot starts by itself once the CLI reports it ready
   * and valid. While a CLI call runs, Cancel is the only control; leaving is offered only once
   * nothing runs. Once OpenBot is up, it says so and offers Open OpenBot (`readyToOpen`).
   */
  if (REGULAR && starting) {
    return (
      <main>
        <SetupRail>{!returning && <Sections at="Start" />}</SetupRail>
        <div className="sheet connection-sheet setup-layout page-first finishing-layout">
          <header className="setup-header-block">
            {/* Not "Getting ready" over a "Getting OpenBot ready" row: Windows F read them as one. */}
            <h1>Finishing setup</h1>
            <p className="lede">
              {readyToOpen
                ? "OpenBot is ready on this computer."
                : leftoverVolumes.length > 0
                  ? "OpenBot starts once you choose what happens to the data a previous installation left."
                  : // Not "setting up" over a failure: it isn't, and the line pushed Retry below
                    // the fold at the window's smallest size.
                    local.stopped && (startFailure ?? local.problem)
                    ? "OpenBot didn't start. See what to do below."
                    : "OpenBot is setting up on this computer. This can take a few minutes."}
            </p>
          </header>
          <div className="setup-body">
            <div className="setup-content">
              {freshInstall || (
                <LocalIntelligence
                  sequence={firstRunRows(
                    startFailure ? { ...local, problem: startFailure } : local,
                  )}
                  offerStart
                  handOff={handOff}
                  open={steps}
                  releaseDue={releaseDue}
                  // A choice for the person, not a failure: the step waits on it, with no Retry.
                  waitingOn={
                    leftoverVolumes.length > 0
                      ? "Choose below what happens to the previous installation’s data."
                      : null
                  }
                />
              )}
              {/* In the card under its rows, as every other choice the step waits on. On Windows F it
              sat above the card's own header and pushed "Finishing setup" down 300 px. */}
              {leftoverVolumes.length > 0 && (
                <StartFresh
                  key={`${root}:${leftoverVolumes.join(",")}:${leftoverContainers.join(",")}`}
                  busy={busy}
                  containers={leftoverContainers}
                  database={Boolean(displayedFailure?.database_reset)}
                  volumes={leftoverVolumes}
                  onStartFresh={startFresh}
                />
              )}
              {goAhead && <PodmanGoAhead goAhead={goAhead} />}
              {pauseCard}
              {updatingLine}
              {/* Leftover data is a choice, offered above, not a failure to report here. */}
              {displayedFailure &&
                !startFailure &&
                leftoverVolumes.length === 0 && (
                  <Failure problem={displayedFailure} />
                )}
              {!local.running &&
                !busy &&
                !readyToOpen &&
                handingOver === null && (
                  <div className="row">
                    <button
                      type="button"
                      className="quiet"
                      onClick={() =>
                        returningToInstallation
                          ? setRefreshIntelligence(false)
                          : setStep("model")
                      }
                    >
                      Back
                    </button>
                  </div>
                )}
            </div>
          </div>
          {/* The last setup choice stays separate while progress and recovery details change. */}
          <footer className="setup-footer">
            {!returning && <UsageDataChoice />}
            {/* Under the usage-data choice, so it is read before OpenBot opens. Its room is kept
                while the steps run: the choice never moves when the button arrives, as it did on
                Windows K when rows arrived above it. */}
            {!returning && (
              <div
                className="row"
                style={
                  readyToOpen || handingOver !== null
                    ? undefined
                    : { visibility: "hidden" }
                }
              >
                <button
                  type="button"
                  onClick={openWhenReady}
                  disabled={
                    !readyToOpen || busy || showing || handingOver !== null
                  }
                >
                  Open OpenBot
                </button>
              </div>
            )}
          </footer>
        </div>
      </main>
    );
  }

  /*
   * A native build that is not running and is not on one of its own screens: about to start by
   * itself (`nativeAuto`), or stopped. Stopped, it says why when something stopped it, and offers
   * its own Start, as Regular's stopped screen does, or the way back to setting it up.
   */
  if (starting) {
    if (nativeAuto) {
      return (
        <SetupPage heading="Starting OpenBot">
          <NativeStartSteps waiting="Starting the local services…" />
        </SetupPage>
      );
    }
    const canStart = nativeAccount && model !== null && modelCanStart();
    return (
      <SetupPage
        heading={
          displayedFailure ? "OpenBot didn't start" : "OpenBot is stopped"
        }
      >
        {displayedFailure && <Failure problem={displayedFailure} />}
        <div className="row">
          {canStart && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setFailure(null);
                setRecoveryFailure(null);
                setStep("connect");
                if (model) void startNative(model);
              }}
            >
              Start OpenBot
            </button>
          )}
          <button
            type="button"
            className="quiet"
            disabled={busy}
            onClick={() => {
              setFailure(null);
              setRecoveryFailure(null);
              if (installationReady) {
                setNativeAccountRoot(root.trim());
                setStep("model");
              } else setStep("welcome");
            }}
          >
            {installationReady ? "Change AI connection" : "Back"}
          </button>
        </div>
      </SetupPage>
    );
  }

  const statusActions = (
    <div className="row">
      <button
        type="button"
        /*
         * The refusal is shown, not swallowed.
         *
         * `show_openbot` answers with "OpenBot is not answering on port 3010 yet, so there is
         * nothing to show" when the app host process is not up, and this button dropped it on
         * the floor. Clicking it then did nothing at all, on a screen headed "OpenBot is
         * running", which is the worst of both: a true sentence was available and the window
         * threw it away.
         */
        onClick={showOpenBot}
        disabled={busy || showing}
      >
        Show OpenBot
      </button>
      <button
        type="button"
        className="quiet"
        onClick={stop}
        disabled={busy || showing}
      >
        Stop OpenBot
      </button>
    </div>
  );
  return (
    <SetupPage
      className="restart-layout returning-layout"
      headed
      rail={
        displayedFailure && steps.length > 0 ? (
          <TaskRail
            task="Starting OpenBot"
            label="OpenBot progress"
            stagesLabel="Stages"
            steps={steps}
          />
        ) : (
          <TaskRail label="OpenBot" />
        )
      }
      footer={statusActions}
      heading={
        forSecurity(displayedFailure) && displayedFailure
          ? displayedFailure.said
          : appTooOld(displayedFailure)
            ? "Update OpenBot"
            : displayedFailure
              ? "OpenBot stopped"
              : "OpenBot is running"
      }
    >
      {/* The back end runs the release it had: information, said where the lede goes. Nothing
          failed, so it is not drawn as a failure and offers no help. */}
      {!displayedFailure && backEndNotice && (
        <p className="lede" role="status">
          {backEndNotice}
        </p>
      )}
      {!displayedFailure && !releaseNotice && !backEndNotice && (
        <p className="lede">
          OpenBot is open in this window. You can also show it or stop it from
          its icon in {trayPlace()}.
        </p>
      )}
      {/* Start went back to the version this installation had. Said before handing over. */}
      {!displayedFailure && releaseNotice && (
        <InlineFailure problem={releaseNotice} />
      )}
      {/* The start's rows only when something failed, to show where. Once OpenBot runs they are
          all done, and they flashed for the moment before it opened with the native side's own
          words ("settings written, credentials stored"). */}
      {/* The rows are in the sidebar; the page keeps only the one that did not finish. */}
      {appTooOld(displayedFailure) && displayedFailure ? (
        <AppTooOld problem={displayedFailure} headed={false} />
      ) : (
        <>
          {displayedFailure && (
            <SetupProgress
              steps={steps.filter((row) => !(row.ok && !row.running))}
            />
          )}
          {displayedFailure && <Failure problem={displayedFailure} />}
        </>
      )}
      {stopping && <StatusLine>Stopping OpenBot…</StatusLine>}
      {showing && <StatusLine>Loading OpenBot…</StatusLine>}

      {/* Under the buttons, as on the stopped screen. A disclosure draws a rule above itself, and
          first in the card it opened the card on a line with nothing above it. */}
      {returningToInstallation && appUpdates}
    </SetupPage>
  );
}

/**
 * The sidebar of a screen about OpenBot on this computer once it is set up: starting it, updating
 * it, or it running. It names the task over its stages, and the page beside it says what is
 * happening now. `headed`: the task is the screen's heading, while it runs; once it stops, the page
 * has a heading of its own. Without a task, only the name of what runs here, at the foot.
 */
function TaskRail({
  task,
  headed = false,
  label,
  stagesLabel,
  steps = [],
}: {
  task?: string;
  headed?: boolean;
  label: string;
  stagesLabel?: string;
  steps?: Progress[];
}) {
  const Title = headed ? "h1" : "p";
  return (
    <aside className="rail update-history" aria-label={label}>
      <Lockup />
      {task && (
        <>
          <header>
            <Title className="rail-title">{task}</Title>
            <p className="update-scope">On this computer</p>
          </header>
          {/* Names and where each stands only: what a row says, its download and its action are
              the page's. */}
          <SetupProgress
            steps={steps.map(
              ({ step, ok, running, position, waiting, paused, note }) => ({
                step,
                ok,
                running,
                position,
                waiting,
                paused,
                note,
                detail: "",
              }),
            )}
            label={stagesLabel}
            showElapsed={false}
            quiet
          />
        </>
      )}
      <div className="rail-foot">OpenBot (Self-Contained)</div>
    </aside>
  );
}

/** The background install's row, when there is one. */
function BehindRow({ row }: { row: Progress | null }) {
  return (
    row && <SetupProgress steps={[row]} label="Background install" quiet />
  );
}

function settleProgress(steps: Progress[], problem?: Problem): Progress[] {
  return steps.map((step) =>
    step.running
      ? {
          ...step,
          running: false,
          ok: !problem,
          detail: problem?.said ?? "Finished.",
        }
      : step,
  );
}
