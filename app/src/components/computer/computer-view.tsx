import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import type { BotBrowserApiState } from "@openbot/shared/bot-browser";
import { COMPUTER_START_WAIT_MS } from "@openbot/shared/computer-start";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  useFittedWidth,
  useFullWidthHeight,
} from "@/components/browser/fitted-window";
import {
  IconDeviceDesktop,
  IconLock,
  IconTerminal2,
  IconWorld,
  IconX,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { statusFill } from "@/components/ui/status-tint";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  botBrowserKeys,
  botBrowserStateQueryOptions,
} from "@/lib/bot-browser/queries";
import type { ClientError } from "@/lib/client";
import {
  COMPUTER_REFUSED_LINE,
  isComputerRefusal,
} from "@/lib/computers/access";
import {
  botsReason,
  passkeyNotice,
  supplySecret,
  waitingReason,
} from "@/lib/computers/control";
import { onDriveRequest, takeDriveRequest } from "@/lib/computers/panel-view";
import {
  type ComputerFailure,
  type ComputerState,
  computerStatusQueryOptions,
} from "@/lib/computers/queries";
import {
  readPageFrame,
  readScreenshot,
  type Screenshot,
  startComputer,
} from "@/lib/computers/screen";
import { WHEEL_CHANGING_WORDS } from "@/lib/computers/state-words";
import { useComputerControl } from "@/lib/computers/use-control";
import {
  useOffersSignInBackToForm,
  useRedesign,
} from "@/lib/deployment/queries";
import { waitAfterFailure } from "@/lib/failure-wait";
import { type Failure, failureSaid, loadFailure } from "@/lib/load-failure";
import { useSignInAtWheel } from "@/lib/passwords/at-wheel";
import { askForPrivateSignIn } from "@/lib/passwords/form-asked";
import { backToSignInFormMutationOptions } from "@/lib/passwords/mutations";
import { passwordKeys } from "@/lib/passwords/queries";
import { queryClient } from "@/query-client";
import { ChannelAvatar } from "../channels/avatar";
import { BotBrowserBar } from "./bot-browser";
import { ComputerBlocked } from "./computer-blocked";
import { ComputerControlButton } from "./computer-controls";
import {
  ComputerOff,
  ComputerStarting,
  ComputerTrouble,
} from "./computer-starting";
import { ComputerStopButton, useComputerStop } from "./computer-stop";
import { ComputerTerminal } from "./computer-terminal";
import {
  LiveScreen,
  type LiveScreenHandle,
  SHARPEST_FRAME_WIDTH,
} from "./live-screen";
import { useElementVisible, usePageVisible } from "./preview-visibility";

/** Explicit blank-browser URLs use placeholder artwork; missing URL fields are treated as real pages. */
function isBlankBrowser(shot: Screenshot): boolean {
  if (shot.url === undefined) return false;
  const url = shot.url.trim();
  return url === "" || url === "about:blank";
}

/** The part of a URL worth putting on screen; the whole thing is rarely readable at this size. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** An address as an address bar draws it: the site, the rest of the address after it, and whether it is secure. */
function addressParts(
  url: string,
): { host: string; rest: string; secure: boolean } | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
      return null;
    const rest = `${parsed.pathname === "/" ? "" : parsed.pathname}${parsed.search}`;
    return {
      host: parsed.host,
      rest,
      secure: parsed.protocol === "https:",
    };
  } catch {
    return null;
  }
}

/**
 * What each finished turn opened, and the frame it ended on, kept outside any component.
 *
 * MODULE SCOPE, BECAUSE THE TILE DOES NOT SURVIVE. A transcript re-renders freely and remounts the
 * tiles in it, and anything held in component state goes with it: the fresh mount has no page yet,
 * behaves for one render like a live turn, and reaches for the live screen. Keyed on the tool call,
 * which is the identity of the turn rather than of the component drawing it.
 *
 * Bounded, because a long conversation is a lot of screenshots. Oldest out first, and a turn whose
 * frame has been dropped falls back to naming its page.
 */
type RememberedTurn = {
  page?: { url?: string; title?: string };
  frame?: { base64: string; url: string };
  /** Whether the server has already been asked, so a turn with no frame is not asked again. */
  asked?: boolean;
};
const REMEMBERED_TURNS = new Map<string, RememberedTurn>();
const MAX_REMEMBERED_TURNS = 40;

function rememberTurn(toolCallId: string, patch: RememberedTurn): void {
  const existing = REMEMBERED_TURNS.get(toolCallId) ?? {};
  /*
   * A FRAME IS WRITTEN ONCE, which is what the server's own insert says and what this has to agree
   * with. Letting a later write win is exactly what went wrong: the tile restored the right frame and
   * then replaced it, one render later, with a screenshot of whatever the Bot had open by then.
   */
  const merged: RememberedTurn = { ...existing, ...patch };
  if (existing.frame) merged.frame = existing.frame;
  REMEMBERED_TURNS.delete(toolCallId);
  REMEMBERED_TURNS.set(toolCallId, merged);
  while (REMEMBERED_TURNS.size > MAX_REMEMBERED_TURNS) {
    const oldest = REMEMBERED_TURNS.keys().next().value;
    if (oldest === undefined) break;
    REMEMBERED_TURNS.delete(oldest);
  }
}

/** Default browser viewport ratio, reserved before the first screenshot arrives. */
const DEFAULT_ASPECT_RATIO = 1280 / 800;

/** Minimum readable inline screen size. */
const DEFAULT_MIN_WIDTH = 320;
const DEFAULT_MIN_HEIGHT = 200;

/** Preload without failing the poll loop when a frame cannot be decoded early. */
async function preloadFrame(base64: string): Promise<void> {
  try {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
  } catch {
    // Let the visible image element handle decode failures.
  }
}

/**
 * A problem worth showing: what is wrong, as a heading, and the sentence that says why. `recoverable` false is a
 * computer that would fail the same way if started again, drawn with no Try again.
 */
type ShownProblem = { title: string; said: string; recoverable?: boolean };

/**
 * How long a computer may go without a frame before that is worth telling anybody.
 *
 * GENEROUS ON PURPOSE. A first start pulls an image, schedules a pod and launches a browser, and a
 * minute is ordinary. The panel used to call the first frameless poll a problem, so every cold start
 * opened on "Can't show the screen right now… ask an admin", in front of a person whose computer was
 * doing exactly what it should. Past the wait a Bot's call gives a cold start (COMPUTER_START_WAIT_MS),
 * with room to spare: until that wait is over, the Bot's step is still waiting, and so is the panel.
 */
const STARTUP_GRACE_MS = COMPUTER_START_WAIT_MS + 30_000;

/** How often a computer that has not drawn a frame yet is asked where it is. */
const STATUS_POLL_MS = 2_000;

/** Identical frames in a row that mean the page has stopped changing. */
const SETTLED_FRAMES = 3;

/** Hard cap for post-action polling on pages that never settle. */
const SETTLE_TIMEOUT_MS = 30_000;

/** Short confirmation window after a secret is sent to the page. */
const SECRET_CONFIRM_MS = 6_000;

/**
 * What the frame says when there is no picture in it.
 *
 * Shared by the card and the full-size view because it is the same fact at either size, and because
 * the full-size view is now reachable with nothing to draw: the wheel lives down there, so a person
 * whose Bot is looking at a blank browser — or whose screen cannot be read at all — has to be able
 * to open it and be told why it is empty, rather than find a disabled frame and no way in.
 */
function NothingToSee({
  problem,
  blocked,
  inButton = false,
  blankBrowser,
  settled,
  page,
  waiting,
  owner = "the Bot's",
  onRetry,
  retrying = false,
  onTurnOn,
  turningOn = false,
  turnOnFailed = false,
}: {
  /** What is wrong, as a heading and the sentence that says why. Drawn with Try again (`ComputerTrouble`). */
  problem: ShownProblem | null;
  /** Try again, from the problem's own button. */
  onRetry: () => void;
  /** A Try again is on its way. */
  retrying?: boolean;
  /** Turn on, for a computer that is off (`ComputerOff`): the press that starts it. */
  onTurnOn: () => void;
  /** A Turn on is on its way. */
  turningOn?: boolean;
  /** The last Turn on could not reach the server. */
  turnOnFailed?: boolean;
  /**
   * Starting the computer was refused for good (the organization is at its computer limit, say). It stays off, and
   * the screen says why in the server's sentence, rather than that it starts when the Bot next uses it.
   */
  blocked?: ClientError | null;
  /** Drawn inside the tile's own button, so nothing in it can be a control or a block. */
  inButton?: boolean;
  blankBrowser: boolean;
  /**
   * Why there is no picture yet, when the reason is ordinary.
   *
   * `starting` is a computer on its way up, which on a first start takes about a minute; `asleep` is
   * one that is off and starts on the Bot's next action. Neither is a problem and neither is drawn as
   * one. A problem is only what is left after a generous wait, or a computer the server says it
   * cannot reach.
   */
  waiting?: "starting" | "asleep" | undefined;
  /** Whose computer, possessive and lower case: "Sales's", or "the Bot's" without a name. */
  owner?: string;
  /** Whether this is a turn that has finished, rather than the browser as it is now. */
  settled?: boolean;
  /** The page that turn opened, named when there is no picture of it. */
  page?: { url?: string; title?: string } | undefined;
}) {
  if (!settled && !problem && blocked)
    // Inside the tile's own button nothing is drawn: the tile draws it beside the button, over the screen, so its
    // link is a link of its own (`BlockedTile`).
    return inButton ? null : (
      <ComputerBlocked
        className="absolute inset-0"
        refusal={blocked}
        title={`Can't start ${owner} computer`}
      />
    );
  /*
   * A problem, and a computer on its way up, are drawn over the tile beside its button, not in it: the
   * problem has buttons of its own, and the start's status and bar are lost to a screen reader inside
   * a button, whose contents are only its name (`ComputerView`).
   */
  if (!settled && problem)
    return inButton ? null : (
      <ComputerTrouble
        className="absolute inset-0"
        onRetry={onRetry}
        recoverable={problem.recoverable ?? true}
        retrying={retrying}
        said={problem.said}
        title={problem.title}
      />
    );
  if (!settled && waiting === "starting")
    return inButton ? null : (
      <ComputerStarting className="absolute inset-0" owner={owner} />
    );
  // Off, with Turn on: a button of its own, so the tile draws it beside its button rather than in it.
  if (!settled && waiting === "asleep")
    return inButton ? null : (
      <ComputerOff
        className="absolute inset-0"
        failed={turnOnFailed}
        onTurnOn={onTurnOn}
        owner={owner}
        turningOn={turningOn}
      />
    );
  return (
    <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 p-4 text-center text-muted-foreground text-sm">
      {settled ? (
        <>
          {/*
            What this turn had open, named rather than drawn.

            The picture is gone: nothing stored it, and fetching one now would show a different page.
            Naming the page is the honest version of the same sentence, and it stays true however
            many times the Bot has browsed since.

            GATED ON THE TURN BEING OVER, not on whether a live frame happens to be in hand. A tile
            that was live a moment ago keeps its last screenshot in state after it settles, and this
            used to check for that: with one held and no frame stored, it fell through to "Waiting
            for the assistant's screen…" and waited there for ever, because the poll that would have
            ended the wait stops the moment a turn settles.
          */}
          {/* A turn that opened no page never gets here: it draws no card at all (see `nothingOpened`). */}
          {page?.url ? (
            <>
              <span className="font-medium">{page.title || "A page"}</span>
              <span className="break-all">{hostOf(page.url)}</span>
              <span>
                Opened during this turn. The screen has moved on since.
              </span>
            </>
          ) : null}
        </>
      ) : blankBrowser ? (
        <span>Nothing is open in the Bot's browser right now.</span>
      ) : (
        <span>Waiting for the Bot's screen…</span>
      )}
    </span>
  );
}

/**
 * The Bot's browser as a window, in the live full-size view: its bar (tabs, the address, back, forward and reload) over
 * its page, framed as one, the page as large as the space left allows at the browser's own shape. The Browser page
 * draws the person's own browser the same way (`components/browser/browser-screen.tsx`), the page inside the tabs'
 * panel with the address. The window is sized to its page (`useFittedWidth`), centred in the space, so the page fills
 * the window with no blank band under or beside it whatever the window's shape. A turn that is over is a picture rather
 * than a browser, and is drawn as it always was.
 */
function BrowserWindow({
  live,
  botId,
  bar,
  aspectRatio,
  minWidth,
  onNavigated,
  start,
  end,
  actions,
  notice,
  offer,
  head,
  cover,
  recordHost,
  children,
}: {
  live: boolean;
  /** The new design's head over the whole window (`#computerWindow .wHead`): whose computer, Screen and Terminal, Close. */
  head?: ReactNode;
  /** Drawn over the browser under the head, the screen kept live beneath it: the Terminal tab. */
  cover?: ReactNode;
  /** Where Record is drawn instead of the toolbar: the head's slot for it. */
  recordHost?: HTMLElement | null;
  botId: string;
  /** The Bot's browser as this person sees it; undefined until it first answers, when the page is drawn barless. */
  bar: BotBrowserApiState | undefined;
  /**
   * The page's shape, width over height, as the page drawn in the window has it: the one the live screen's frames say,
   * which is not always the browser's usual 1280 by 800 (a sign-in window a page opens is taller than it is wide).
   */
  aspectRatio: number;
  /** The narrowest the window is drawn, whatever its page's shape, so it is never a sliver (`fittedWidth`). */
  minWidth: number;
  /** An address typed in the bar went: the keyboard goes back to the page. */
  onNavigated: () => void;
  /**
   * The Bot drives its browser, and the person may take over: a press or the wheel anywhere on the browser asks
   * whether to. A layer over the window takes them, since its controls are disabled and a disabled button hears no
   * press; the window's own controls that work without the wheel are drawn above it (`ABOVE_THE_OFFER`).
   */
  offer?: () => void;
  /** The window's own controls, in the browser's frame (`BotBrowserBar`). */
  start?: ReactNode;
  end?: ReactNode;
  actions?: ReactNode;
  notice?: ReactNode;
  children: ReactNode;
}) {
  const space = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);
  // Never wider than its page draws the Bot's screen 1:1, so the browser stretches no frame (`SHARPEST_FRAME_WIDTH`).
  /*
   * Sized for the page actually drawn in it. It was sized for 1280 by 800 whatever the page, and a page taller than
   * that (Google's sign-in window, reported from OpenBot Desktop 8 Dec 2026) read as bars taller than the room, so the
   * window came out no width at all: a white line over the dimmed app. The floor is what stops a shape it is not told
   * of ever doing that again.
   */
  const width = useFittedWidth(space, frame, aspectRatio, {
    shown: live,
    minWidth,
    sharpest: SHARPEST_FRAME_WIDTH,
  });
  const tallest = useFullWidthHeight(space, frame, aspectRatio, {
    shown: live,
    sharpest: SHARPEST_FRAME_WIDTH,
  });
  if (!live) return children;
  return (
    // Never less than a screen a person can work in: in a short window the card grows past it and the view scrolls.
    // Top-aligned, as the wheel's column beside it is.
    //
    // `basis-0`, a length: the space is what the card has left once the wheel and Record have theirs, in a narrow
    // window too, where they are under it. `flex-1` alone starts from 0%, which in a card as tall as its content is
    // the page's own height at the window's full width: the page took the window and Record was below the fold,
    // where a person scrolling over the Bot's page (which scrolls that page) never found it.
    //
    // NO TALLER THAN THE WINDOW AT FULL WIDTH, under a narrow window's wheel (`--page-room`, `useFullWidthHeight`).
    // On a phone the window takes the full width and is still shorter than what the card has left, and the rest of
    // the space, the floor's included, was a blank band between the Bot's page and Hand back. Held to the window's
    // tallest, the wheel sits right under it and what is left is at the card's foot. Beside the wheel, in a wide
    // window, the space is the column's height as before.
    <div
      ref={space}
      // Click-through around the window, so a click beside it reaches the dimmed app behind, which closes.
      className="computer-window-space pointer-events-none flex min-w-0 flex-1 basis-0 items-start justify-center max-lg:max-h-(--page-room) max-lg:min-h-[min(var(--page-room,100svh),calc(var(--spacing)*80))] lg:min-h-80"
      style={
        tallest === undefined
          ? undefined
          : ({ "--page-room": `${tallest}px` } as CSSProperties)
      }
    >
      {/* Clipped rather than hidden: a hidden overflow would let this shrink below the screen's own floor. */}
      {/* The window over the app: the browser's frame, lifted off the dimmed page under it. */}
      <div
        ref={frame}
        className="computer-window-frame pointer-events-auto relative flex w-full min-w-0 flex-col overflow-clip rounded-xl border border-border bg-background shadow-2xl"
        style={width === undefined ? undefined : { width }}
      >
        {offer ? (
          <div
            aria-hidden="true"
            className="absolute inset-0 z-10"
            data-slot="offer-control"
            onPointerDown={(event) => {
              event.preventDefault();
              offer();
            }}
            onWheel={offer}
          />
        ) : null}
        {head}
        {/*
          Under a head, the browser and what covers it share one box, so the Terminal tab covers the browser and never
          the head. The screen stays mounted under it, its stream open, so Screen is back at once.
        */}
        {head ? (
          <div className="relative flex min-h-0 flex-1 flex-col">
            <BotBrowserBar
              actions={actions}
              botId={botId}
              end={end}
              notice={notice}
              onNavigated={onNavigated}
              recordHost={recordHost}
              start={start}
              state={bar}
            >
              <div className="bg-background">{children}</div>
            </BotBrowserBar>
            {cover ? (
              <div className="computer-window-cover" role="tabpanel">
                {cover}
              </div>
            ) : null}
          </div>
        ) : (
          <BotBrowserBar
            actions={actions}
            botId={botId}
            end={end}
            notice={notice}
            onNavigated={onNavigated}
            start={start}
            state={bar}
          >
            {/* The page flush under the bar, as in the person's own browser (browser-screen.tsx). */}
            <div className="bg-background">{children}</div>
          </BotBrowserBar>
        )}
      </div>
    </div>
  );
}

/** A control of the window's own that works without the wheel, drawn above the layer that offers it (`offer`). */
export const ABOVE_THE_OFFER = "relative z-20";

type Props = {
  /** Which computer to watch. One shared computer unless each Bot has been given its own. */
  computerId: string;
  /** Off by default so idle Bot screens do not poll indefinitely. */
  active?: boolean;
  intervalMs?: number;
  /** Width divided by height. Overridable for a Bot whose computer is not the default shape. */
  aspectRatio?: number;
  minWidth?: number;
  minHeight?: number;
  /** Whose screen this is, drawn as a small badge over the frame. Absent, no badge is drawn. */
  name?: string;
  /**
   * The page this turn left the browser on, for a turn that has finished.
   *
   * A conversation is a record, and a record must not change its mind. Without this, reopening a
   * conversation made every past turn fetch the screen as it is now, so an answer about Hacker News
   * from an hour ago sat under a picture of whatever the Bot has open today. The frame was live, the
   * caption was not, and the turn read as though it had browsed somewhere it never went.
   */
  page?: { url?: string; title?: string };
  /**
   * Whether the turn this tile belongs to has ended.
   *
   * SEPARATE FROM HAVING A PAGE. A navigation that was refused, failed or stopped ends without one,
   * and a tile that decided history by "do I have a page" left exactly those turns polling the live
   * screen for ever, under an answer that had nothing to do with what was on it.
   */
  finished?: boolean;
  /**
   * The tool call this tile belongs to, which is what a kept frame is filed under.
   *
   * Without it the tile can still name the page; with it, it can show the page. Optional because the
   * side panel is not a turn and has nothing to remember.
   */
  toolCallId?: string;
  /** How long to wait for a first frame before calling it a problem. Shortened by tests. */
  startupGraceMs?: number;
  /**
   * This is the Computer panel's live screen, which opens full size when the person asks to drive this computer
   * (`driveComputer`: a sign-in they took over). Only one view of a computer answers that, so only the panel's.
   */
  opensToDrive?: boolean;
  /**
   * Drawn inside the conversation's card for the Bot needing the person (`BrowserWaitCard`), which says what the Bot
   * needs and offers Cancel request itself: the tile leaves out its own line and link for them, and keeps the screen
   * with Take control on it.
   */
  inCard?: boolean;
  /**
   * The new design's computer panel, which says who has the wheel in one block under the screen
   * (`ComputerPanelControl`): the tile draws the screen alone, without its own strip, request lines or foot.
   */
  bare?: boolean;
};

export function ComputerView({
  computerId,
  active = true,
  intervalMs = 1000,
  aspectRatio = DEFAULT_ASPECT_RATIO,
  minWidth = DEFAULT_MIN_WIDTH,
  minHeight = DEFAULT_MIN_HEIGHT,
  name,
  page,
  finished,
  toolCallId,
  startupGraceMs = STARTUP_GRACE_MS,
  opensToDrive = false,
  inCard = false,
  bare = false,
}: Props) {
  const redesign = useRedesign();
  /** The full-size window's tab in the new design: the Bot's screen, or its terminal. */
  const [windowView, setWindowView] = useState<"screen" | "terminal">("screen");
  /** The head's slot Record is drawn in, in the new design (`BotBrowserBar`'s `recordHost`). */
  const [recordHost, setRecordHost] = useState<HTMLElement | null>(null);
  const [shot, setShot] = useState<Screenshot | null>(null);
  /**
   * The last screenshot that was attempted and failed. Held, not shown: see `shownProblem` below.
   */
  const [problem, setProblem] = useState<string | null>(null);
  /** What the last poll said about a computer that is not ready, which it says without waking it. */
  const [polledState, setPolledState] = useState<ComputerState | null>(null);
  /** What the last poll said about a computer that can't start: why, and whether trying again may work. */
  const [polledFailure, setPolledFailure] = useState<ComputerFailure | null>(
    null,
  );
  /** Set once a computer has gone `startupGraceMs` without a frame. */
  const [stalled, setStalled] = useState(false);
  const [expanded, setExpanded] = useState(false);
  /** Leaving while holding the wheel: asked first whether to hand it back (`leavePrompt`). */
  const [leaving, setLeaving] = useState(false);
  /** The browser touched while the Bot drives it: asked whether to take the wheel (`offerPrompt`). */
  const [offering, setOffering] = useState(false);
  /** The full-size view's live screen, which the bar hands the keyboard back to once an address goes. */
  const screen = useRef<LiveScreenHandle>(null);
  const [streamProblem, setStreamProblem] = useState<string | null>(null);
  /** The live page's shape, width over height, as its frames say (`LiveScreen`'s `onPageRatio`). */
  const [livePageRatio, setLivePageRatio] = useState<number | null>(null);
  /** A dropped live stream being retried on its own. A badge, never the overlay. */
  const [reconnecting, setReconnecting] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  /**
   * A finished turn is history, and history is not polled.
   *
   * While a turn runs, the frames are that turn's own and freeze where it left them, which is right.
   * Reopening the conversation later is the case this guards: the component mounts with no frame,
   * and fetching one would put today's page under yesterday's answer. It shows the page that turn
   * actually left open instead, which is the thing being remembered.
   *
   * `page` is what marks a turn as settled history rather than one still going, so a caller that
   * knows nothing about the page keeps the old behaviour and nothing regresses.
   *
   * DELIBERATELY NOT "AND WE HAVE NO FRAME YET". That is what this said first, and it undid itself:
   * restoring the kept frame set the frame, which made the turn stop counting as history, which
   * restarted the polling this exists to prevent, which replaced the restored picture with the live
   * one. The turn being over is the fact; whether a picture has arrived yet is not.
   */
  if (toolCallId && page?.url) rememberTurn(toolCallId, { page });
  const knownPage =
    page?.url !== undefined
      ? page
      : toolCallId
        ? REMEMBERED_TURNS.get(toolCallId)?.page
        : undefined;
  const keptFrame = toolCallId
    ? (REMEMBERED_TURNS.get(toolCallId)?.frame ?? null)
    : null;
  /** Bumped when a frame arrives, because the store it lands in is not React state. */
  const [, setFrameArrived] = useState(0);

  const settled = !active && (finished || Boolean(knownPage));
  const {
    control,
    busy: changingControl,
    change: changeControl,
    refresh: refreshControl,
    problem: controlProblem,
    someoneElse,
    refused: controlRefused,
    changing: changingTo,
    turnedAt,
  } = useComputerControl(computerId, !settled);
  /*
   * STOP OVER THE WHOLE PAGE. The live screen full size covers the message box at every width: while a run is live it
   * offers that box's Stop beside Take control (./computer-stop.tsx). A turn that is over is a record, with no Stop.
   */
  const stop = useComputerStop(computerId, redesign && expanded && !settled, {
    pending: changingControl,
    turnedAt,
  });
  // What a press of the wheel that is going asks for, said where the wheel's state is said (Handing back…).
  const underWay = changingTo ? WHEEL_CHANGING_WORDS[changingTo] : null;
  /** The screenshot was refused: this person may not see the Bot's computer (lib/computers/access.ts). */
  const [screenRefused, setScreenRefused] = useState(false);
  /** Held only until it is sent. Never lifted into a URL, a log, or anything that outlives this form. */
  const [secret, setSecret] = useState("");
  // The refusal kept whole, not as its words, so a hold is drawn calmly (`failureSaid`).
  const [secretProblem, setSecretProblem] = useState<Failure | null>(null);
  const [sendingSecret, setSendingSecret] = useState(false);
  const pageVisible = usePageVisible();
  const [previewRef, previewIntersecting] = useElementVisible<HTMLElement>();
  /** The signed-in person holds the wheel. Someone else holding it on a shared Bot is not them driving. */
  const driving =
    control?.holder === "human" && !control.transitioning && !someoneElse;
  /** Read by the polling loop without restarting it on control changes. */
  const drivingRef = useRef(false);
  drivingRef.current = driving;

  /** Secret prompts keep the screen live even though the human does not hold the wheel. */
  const secretPending = Boolean(control?.secretWanted);
  const secretPendingRef = useRef(false);
  secretPendingRef.current = secretPending;
  // A new request is a fresh start: what went wrong with the last one is not news about it.
  const secretAsked = control?.secretId ?? control?.secretWanted;
  useEffect(() => {
    if (secretAsked) setSecretProblem(null);
  }, [secretAsked]);
  // Held in a ref so a slow response cannot overwrite a newer frame after the component moved on.
  const generation = useRef(0);
  /** Force a short watch window after non-Bot actions such as secret entry. */
  const watchUntil = useRef(0);

  const visualVisible = pageVisible && (expanded || previewIntersecting);
  /**
   * The full-size view is showing the live stream, which is the screen as it is, frame by frame.
   *
   * The screenshot poll stops then. It went on underneath, once a second: a full-size PNG taken in the
   * same browser the person was driving, and a re-render of this whole view, which showed as a hitch
   * every second and a caret that blinked out. Worked out the same way `showLiveScreen` is below.
   */
  const liveStreamOpen =
    expanded &&
    !settled &&
    (driving || (shot !== null && !isBlankBrowser(shot)));
  // Never for a computer this person may not see: asking again gets the same refusal.
  const polling =
    visualVisible && !liveStreamOpen && !screenRefused && !controlRefused;

  /*
   * The frame this turn's page was showing, fetched once and then kept.
   *
   * A READ, AND ONLY A READ. The tile used to capture the frame itself once the turn went inactive,
   * and it kept filing the wrong picture: a reopened turn and one that has just finished look
   * identical from in here, the same computer is driven by other conversations between the two, and
   * a resumed computer starts blank. The frame is now taken on the server the moment the navigation
   * succeeds, which is the one moment the screen is certainly showing the page that was asked for,
   * so there is nothing left here to race.
   */
  useEffect(() => {
    if (!toolCallId || !settled) return;
    const remembered = REMEMBERED_TURNS.get(toolCallId);
    /*
     * Asked once per turn, answer or not. Without remembering the empty answer, every turn from
     * before this shipped refetched nothing on every remount, which on a long transcript is one
     * pointless request per turn per scroll.
     */
    if (remembered?.frame || remembered?.asked) return;
    let current = true;

    void (async () => {
      const stored = await readPageFrame(computerId, toolCallId);
      if (!current) return;
      rememberTurn(toolCallId, {
        asked: true,
        ...(stored ? { frame: { base64: stored.frame, url: stored.url } } : {}),
      });
      if (stored) setFrameArrived((n) => n + 1);
    })();

    return () => {
      current = false;
    };
  }, [computerId, toolCallId, settled]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `secretPending` intentionally restarts settled polling.
  useEffect(() => {
    if (settled) return;
    if (!polling) return;
    const mine = ++generation.current;
    let timer: ReturnType<typeof setTimeout>;
    // Consecutive identical frames observed during post-action settling.
    let unchanged = 0;
    let lastFrame = "";
    const graceStartedAt = Date.now();
    /*
     * Failed reads in a row, and why the last one failed: each asks again later than the one before,
     * never sooner than the server said, and not on a timer at all where asking again can't change
     * the answer (`failure-wait.ts`). A screen that couldn't be read was asked every second for as
     * long as the panel was open, a 429 included.
     */
    let failures = 0;
    let lastFailure: unknown;

    /** Continue while active, human-driven, secret-pending, or not yet visually settled. */
    const shouldContinue = () => {
      if (active) return true;
      if (drivingRef.current) return true;
      if (secretPendingRef.current) return true;
      if (Date.now() < watchUntil.current) return true;
      if (Date.now() - graceStartedAt > SETTLE_TIMEOUT_MS) return false;
      return unchanged < SETTLED_FRAMES;
    };

    // Always fetch at least one frame; only repeated refreshes are conditional.
    const tick = async () => {
      try {
        const { frame, error, thrown, notReady, refused } =
          await readScreenshot(computerId);
        if (generation.current !== mine) return;
        failures = !frame && !notReady && !refused ? failures + 1 : 0;
        lastFailure = thrown;

        if (refused) {
          /*
           * Not this person's to see. It used to be held as a failed screenshot, which a computer not known to be
           * ready reads as one still coming up: "Starting the Bot's computer…" for ever. Asked again it says the
           * same, so it is not asked again.
           */
          setScreenRefused(true);
          setProblem(null);
          setShot(null);
          return;
        }
        if (notReady) {
          /*
           * Asleep or starting, said by the server without waking the computer. Not a problem:
           * nothing has failed, so the last failure (if any) is no longer the news.
           */
          setPolledState(notReady.state);
          setPolledFailure(
            notReady.state === "failed"
              ? {
                  ...(notReady.reason ? { reason: notReady.reason } : {}),
                  ...(notReady.reasonCode
                    ? { reasonCode: notReady.reasonCode }
                    : {}),
                  recoverable: notReady.recoverable === true,
                }
              : null,
          );
          setProblem(null);
          /*
           * A frame from before the computer went to sleep is not what it shows now, and keeping it
           * would also keep the live stream mounted, which reconnects to a computer nobody woke.
           */
          setShot(null);
        } else if (!frame) {
          setProblem(error ?? "The screen isn't available right now.");
          /*
           * The state is unknown again, not whatever the last not-ready answer said. A stale
           * "absent" would keep calling a computer that is failing "off", and an off computer is
           * never timed out, so the failure would never be shown. Cleared, the status read resumes.
           */
          setPolledState(null);
        } else {
          // Exact byte comparison is the settling signal.
          unchanged = frame.base64 === lastFrame ? unchanged + 1 : 0;
          lastFrame = frame.base64;
          // Decode before swapping to avoid blanking the visible image during data URL changes.
          await preloadFrame(frame.base64);
          if (generation.current !== mine) return;
          setShot(frame);
          setProblem(null);
          setPolledState(null);
        }
      } finally {
        if (generation.current === mine && shouldContinue()) {
          const wait =
            failures > 0
              ? waitAfterFailure(lastFailure, failures, intervalMs)
              : intervalMs;
          if (wait !== null) timer = setTimeout(tick, wait);
        }
      }
    };

    void tick();
    return () => {
      generation.current++;
      clearTimeout(timer);
    };
  }, [computerId, active, intervalMs, secretPending, settled, polling]);

  /*
   * Where the computer is in its life, until there is a picture to show.
   *
   * The status route never wakes a computer, so this is safe to poll while one is starting. It is
   * what the panel knows before its first screenshot has come back, and the only word on a computer
   * the server cannot reach. Once a frame arrives the frame is the answer and this stops asking, and
   * so it does while the screenshot poll is itself reporting the state, which it does every second.
   * A failed status read is "not known yet", never a problem in itself.
   */
  const status = useQuery({
    ...computerStatusQueryOptions(computerId),
    enabled:
      !settled &&
      visualVisible &&
      shot === null &&
      polledState === null &&
      !screenRefused &&
      !controlRefused,
    refetchInterval: (query) =>
      isComputerRefusal(query.state.error) ? false : STATUS_POLL_MS,
    retry: false,
  });
  /**
   * This person may not see the Bot's computer: any of the reads said so (lib/computers/access.ts). Nothing is read
   * again, nothing is started, and the screen says so in place of a computer starting or a wheel being checked.
   */
  const refused =
    !settled &&
    (screenRefused || controlRefused || isComputerRefusal(status.error));
  /**
   * The fresher of the two answers: the poll that just ran, else the status read. A state a newer
   * server sends that this app doesn't know is none of the ones below: the screen waits for a frame.
   */
  const computerState: string | undefined = polledState ?? status.data?.state;
  /**
   * A computer that tried to start and can't (a crash it keeps repeating, a disk it can't write to, past its start deadline), as
   * the server says it: why, and whether trying again may work. Not a computer on its way up, so nothing waits on it.
   */
  const failure: ComputerFailure | null =
    computerState !== "failed"
      ? null
      : polledState === "failed"
        ? (polledFailure ?? { recoverable: false })
        : {
            ...(status.data?.reason ? { reason: status.data.reason } : {}),
            ...(status.data?.reasonCode
              ? { reasonCode: status.data.reasonCode }
              : {}),
            recoverable: status.data?.recoverable === true,
          };
  /*
   * OPENING THE SCREEN NEVER STARTS A COMPUTER; TURN ON DOES.
   *
   * Nothing this view reads starts a computer. It used to start one that was off as the screen came into view, so a
   * conversation scrolled past, or a Computer left open in a tab, started computers nobody had asked for (a GET or a
   * mount is never a request to change anything: RFC 9110's safe methods; React's "a request caused by a particular
   * interaction goes in its event handler"). A computer that is off says so, with Turn on (`ComputerOff`), the press
   * that starts it, as Try again is for one that can't be reached. The Bot's own action starts it as it always did.
   */
  const [startAsked, setStartAsked] = useState(false);
  /** Starting it was refused for good: what the screen says while the computer stays off (`NothingToSee`). */
  const [startBlocked, setStartBlocked] = useState<ClientError | null>(null);
  /** Turn on was pressed and the server has not answered yet. */
  const [turningOn, setTurningOn] = useState(false);
  /** The last Turn on reached no answer: said beside the button, so the press is never met with nothing. */
  const [turnOnFailed, setTurnOnFailed] = useState(false);
  // A picture is a computer that is up, whatever the state reads have or have not said yet.
  const hasFrame = shot !== null;
  /*
   * "Starting" only once the server says it is. Until then, and for a server that has no such call, the screen says
   * what it always said: the computer is off, and Turn on is still there to press.
   */
  const turnOn = () => {
    setTurningOn(true);
    setTurnOnFailed(false);
    void startComputer(computerId).then(({ state, refused }) => {
      setTurningOn(false);
      if (state === "starting" || state === "ready") {
        setStartAsked(true);
        setPolledState(state);
      }
      if (refused) setStartBlocked(refused);
      if (!state && !refused) setTurnOnFailed(true);
    });
  };
  useEffect(() => {
    // Up, or on its way: what the server says is the news again, and a later "off" is one.
    if (computerState && computerState !== "absent") {
      setStartAsked(false);
      setStartBlocked(null);
    }
  }, [computerState]);
  /**
   * Off, and staying off until the Bot uses it. In a turn, an absent computer is one the Bot's action
   * is about to start, and one this screen has just asked for is on its way.
   */
  const asleep = computerState === "absent" && !toolCallId && !startAsked;
  /**
   * The wait for a first frame is over for good: a frame came, the computer is off, it can't start, or this is a record
   * or a computer this person may not see. Not a screen that is out of sight for a moment.
   */
  const waitEnded =
    settled || hasFrame || asleep || refused || failure !== null;
  /** Waiting for a first frame, for a reason that can end. A computer that is off waits for the Bot. */
  const waitingForFrame = visualVisible && !waitEnded;

  /** Each Try again starts the wait for a first frame over. */
  const [attempt, setAttempt] = useState(0);
  const [retrying, setRetrying] = useState(false);
  /**
   * When this wait for a first frame began. ONE CLOCK PER START, not per look: the wait used to start over each time
   * the screen went out of sight and back (another tab, another window, the tile scrolled away) or the state read
   * changed, so a computer that never came up could keep a person on "Starting" for ever without the wait ever
   * running out. Kept across all of those; set again only by Try again or once the wait has ended.
   */
  const waitStartedAt = useRef<number | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` restarts the wait.
  useEffect(() => {
    if (waitEnded) {
      waitStartedAt.current = null;
      setStalled(false);
      return;
    }
    // Out of sight: the clock keeps running, and is read again when the screen is back.
    if (!waitingForFrame) return;
    if (waitStartedAt.current === null) waitStartedAt.current = Date.now();
    const left = startupGraceMs - (Date.now() - waitStartedAt.current);
    if (left <= 0) {
      setStalled(true);
      return;
    }
    const timer = setTimeout(() => setStalled(true), left);
    return () => clearTimeout(timer);
  }, [waitEnded, waitingForFrame, startupGraceMs, attempt]);
  /*
   * TRY AGAIN, from a computer that can't be reached or has gone past the wait. The person pressed
   * it, so the computer is asked for once more (`startComputer`): one that is off starts, and one that
   * is up or on its way is left as it is and answers with where it is. The wait starts over, and what
   * the server answers is the state until the next poll says otherwise.
   */
  const retry = () => {
    setRetrying(true);
    setProblem(null);
    setStalled(false);
    waitStartedAt.current = null;
    setAttempt((n) => n + 1);
    void startComputer(computerId).then(({ state, refused }) => {
      setRetrying(false);
      if (state === "starting" || state === "ready") setStartAsked(true);
      if (state) setPolledState(state);
      if (refused) setStartBlocked(refused);
    });
  };

  /*
   * Input forwarding lives in LiveScreen on the socket. The full-size view is a Base UI dialog, so
   * it closes on Escape, keeps Tab inside itself and makes the page behind it inert. A screen being
   * driven takes Tab as a key for the Bot's browser and lets Escape through, which takes the
   * keyboard off it on the way out.
   */
  const opener = useRef<HTMLElement | null>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const openExpanded = () => {
    opener.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setExpanded(true);
  };
  /*
   * ASKED TO DRIVE, IT OPENS FULL SIZE. A sign-in the person took over puts them at the wheel and sends them here: the
   * live browser, large, with the keyboard on it, as ChatGPT, Gemini and Chrome open their agent's browser on "Take
   * over". Asked before this panel mounted (it opens for the ask), the ask waits for it.
   */
  const openToDrive = useRef(openExpanded);
  openToDrive.current = openExpanded;
  useEffect(() => {
    if (!opensToDrive) return;
    if (takeDriveRequest(computerId)) openToDrive.current();
    return onDriveRequest((asked) => {
      if (asked === computerId && takeDriveRequest(computerId))
        openToDrive.current();
    });
  }, [opensToDrive, computerId]);
  /** Back to what opened it, or to the picture that opens it when that has gone. */
  const focusAfterClose = () =>
    opener.current?.isConnected
      ? opener.current
      : expandButton.current?.isConnected
        ? expandButton.current
        : true;

  /*
   * The Bot's browser as the person working in it sees it: the bar above the screen and Record under it. Read only
   * while the screen is open full size and live, every second, as the screen itself is watched; a finished turn is a
   * record and has neither.
   */
  const botBrowser = useQuery({
    ...botBrowserStateQueryOptions(computerId),
    // Not for a computer refused a start, which has no browser to read.
    enabled: expanded && !settled && !startBlocked && !refused,
  });
  /*
   * Read again the moment the wheel changes hands, rather than up to a second later: the bar and Record go live, or
   * still, with the button the person just pressed.
   */
  const holder = control ? `${control.holder}:${control.heldBy ?? ""}` : null;
  useEffect(() => {
    if (holder === null) return;
    void queryClient.invalidateQueries({
      queryKey: botBrowserKeys.state(computerId),
    });
  }, [computerId, holder]);
  /** Whether the full-size view draws the Bot's browser's bar over the screen. A turn that is over has none. */
  const barState = settled ? undefined : botBrowser.data;

  // Always render the card frame; help/secret controls live below the conditional picture.
  /*
   * A finished turn is never "blank": it opened a page, and that is what it shows or names. Only a
   * live browser can be sitting on about:blank.
   */
  const blankBrowser = !settled && shot ? isBlankBrowser(shot) : false;

  const owner = name ? `${name}'s` : "the Bot's";
  /**
   * The problem worth showing, which is not the same as the last one that happened.
   *
   * A computer the server says it cannot reach is a problem at once. Anything else that failed is
   * shown only once the wait has run past what a start can take, because before then a failed
   * screenshot is far more often a browser still launching than a broken computer.
   */
  const shownProblem: ShownProblem | null = failure
    ? {
        title: `Can't start ${owner} computer`,
        said: failure.reason ?? "It stopped each time it started.",
        recoverable: failure.recoverable,
      }
    : computerState === "unreachable"
      ? {
          title: `Can't reach ${owner} computer`,
          said: "It isn't answering right now.",
        }
      : stalled
        ? {
            title: "Can't show the screen right now",
            said: problem ?? "It's taking longer than usual to start.",
          }
        : null;
  /**
   * The calm sentence, when there is no picture and nothing wrong.
   *
   * A ready computer that has simply not sent its first frame yet keeps the plain "Waiting for the
   * Bot's screen…", and so does one whose state is not known yet: saying "Starting" over a computer
   * that is already running would be the panel inventing a delay. A failed screenshot from a computer
   * that is not known to be ready is read as one still coming up.
   */
  const waiting: "starting" | "asleep" | undefined = asleep
    ? "asleep"
    : computerState === "starting" ||
        computerState === "absent" ||
        (problem !== null && computerState !== "ready")
      ? "starting"
      : undefined;

  /*
   * Sized from the ratio, never from the payload, so the frame is identical while a screen is
   * loading, once it arrives, and while the browser has nothing open. A blank browser used to
   * collapse to a strip of text; that made the panel change shape the moment a page opened, and a
   * surface whose whole job is showing a screen kept surprising the layout around it.
   */
  const frameStyle = { aspectRatio, minWidth, minHeight };
  /**
   * What this tile draws: the kept frame for a turn that is over, the live one while it runs.
   *
   * A finished turn never draws `shot`. It may hold one, caught in the render between mounting and
   * its result arriving, and that frame is of whatever the Bot has open now rather than of this turn.
   */
  const drawn = settled
    ? keptFrame
    : shot
      ? { base64: shot.base64, url: shot.url ?? "" }
      : null;
  /** Whether there is a page to draw. A blank browser and an unreadable screen are both "no". */
  const showScreen = drawn !== null && !blankBrowser;
  /**
   * Whether the full-size view has a stream worth opening.
   *
   * Nothing to draw, and it says so in the same words the card does — but somebody holding the wheel
   * gets the live socket whatever is on it, because once a person is driving the stream is the truth
   * about the page and a placeholder over it would be the view arguing with them.
   */
  const showLiveScreen = !settled && (showScreen || driving);
  /** The shape the full-size view draws its page at: the live page's own while it is live, the browser's usual else. */
  const pageRatio = showLiveScreen
    ? (livePageRatio ?? aspectRatio)
    : aspectRatio;
  /** A computer that can't be reached, or has gone past the wait, said over the tile in place of its screen. */
  const troubleShown =
    !showScreen && !settled && !startBlocked && shownProblem !== null;
  /**
   * The wheel's strip at the tile's foot: who has control, and Take control. Not on a record, nor for a computer
   * refused a start or one that can't be reached, which have no screen to drive, nor for the person driving, who
   * has the full-size view's own.
   */
  const stripShown =
    !bare &&
    !settled &&
    !startBlocked &&
    !troubleShown &&
    !(driving && !control?.transitioning);
  /**
   * Whether the wheel in somebody's hands is the wheel THIS tile is showing.
   *
   * A person can take control mid-navigation, and the turn then settles under them. `driving` stays
   * true, because it is true: they are driving the browser. It is just not the browser in this
   * picture any more. Left ungated, the frozen tile asserted "You have control" over a page from an
   * hour ago, with the hand-back footer already gone and the backdrop refusing to close because it
   * believed somebody was driving it.
   */
  const wheelHere = driving && !settled;
  /** The sign-in the person holds the wheel for, whose hand-back is "I've signed in" (`useSignInAtWheel`). */
  const signInAtWheel = useSignInAtWheel(control, wheelHere);
  /*
   * THE WAY BACK, WHERE THE PERSON IS. A take-over is one press into this screen, so the private sign-in it came from
   * is a dialog they have left. Going back is said here, beside why they hold the wheel: the sign-in returns to the
   * step it was taken from, the server takes the browser back for the Bot, this screen closes, and the private
   * sign-in opens again (the conversation's card, or the sign-in's own page). Only where the server offers it.
   */
  // Asked only while the wheel is held for a sign-in: every view of a computer reading it besides restarted a failed
  // read of the deployment each time one mounted, under the panel that waits on that same read.
  const offersBackToForm = useOffersSignInBackToForm(Boolean(signInAtWheel));
  const goingBack = useMutation(backToSignInFormMutationOptions(queryClient));
  // Absent where the view is drawn without the app's router (its tests).
  const router = useRouter({ warn: false });
  const backToForm =
    signInAtWheel && offersBackToForm ? (
      <Button
        className="h-auto px-0 align-baseline"
        size="sm"
        variant="link"
        disabled={goingBack.isPending}
        onClick={() => {
          const id = signInAtWheel.id;
          goingBack.mutate(id, {
            onSuccess: () => {
              setExpanded(false);
              // No card here to open it (a sign-in opened from a link): its own page.
              if (!askForPrivateSignIn(id))
                void router?.navigate({
                  to: "/sign-in/$requestId",
                  params: { requestId: id },
                });
            },
          });
        }}
      >
        {goingBack.isPending ? "Going back…" : "Back to private sign-in"}
      </Button>
    ) : null;
  /** What the Bot asked for the wheel for, when it asked, and that the page wants a passkey once it does. */
  const reason = waitingReason(control);
  /** The page in front of the person holding the wheel asked for a passkey: the way through, said where they are. */
  const passkey = passkeyNotice(control);
  /** Said to the person holding the wheel: the passkey's way through when there is one, else the Bot's reason. */
  const drivingReason = passkey ?? botsReason(control);

  /**
   * Leaving the Bot's screen: Close, Escape, or a click on the dimmed app around it. While the person holds the wheel,
   * leaving asks first (`leavePrompt`): the Bot can't carry on until it has the wheel back, and a person who closed
   * the window may not think to come back to hand it over.
   */
  const close = () => {
    if (wheelHere) setLeaving(true);
    else setExpanded(false);
  };

  /**
   * Asked as the person leaves while holding the wheel: hand it back and close (the usual answer, so the button that
   * does it is the main one), close and keep it (to come back to the page, the wheel still theirs), or stay.
   */
  const leavePrompt = (
    <Dialog open={leaving} onOpenChange={setLeaving}>
      <DialogContent
        className="computer-confirm"
        overlayClassName="bg-black/20 supports-backdrop-filter:backdrop-blur-sm"
      >
        <DialogHeader>
          {/* The new design asks the question itself, and says what keeping it means. */}
          <DialogTitle>
            {redesign ? "Hand the computer back?" : "You still have control"}
          </DialogTitle>
          <DialogDescription>
            {redesign
              ? `${name ?? "The Bot"} will wait if you keep control.`
              : `Hand control back to ${name ?? "the Bot"} so it can carry on, or keep it and come back later.`}
          </DialogDescription>
        </DialogHeader>
        {controlProblem ? (
          <DialogBody className="mt-4">
            <p className="text-destructive text-sm" role="alert">
              {controlProblem}
            </p>
          </DialogBody>
        ) : null}
        <DialogFooter className="mt-4">
          <Button onClick={() => setLeaving(false)} size="sm" variant="ghost">
            Stay
          </Button>
          <Button
            onClick={() => {
              setLeaving(false);
              setExpanded(false);
            }}
            size="sm"
            variant="outline"
          >
            Keep control
          </Button>
          <Button
            disabled={changingControl}
            onClick={async () => {
              if (await changeControl?.("release")) {
                setLeaving(false);
                setExpanded(false);
                if (signInAtWheel)
                  void queryClient.invalidateQueries({
                    queryKey: passwordKeys.all,
                  });
              }
            }}
            size="sm"
          >
            {signInAtWheel ? "I've signed in" : "Hand back"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  /**
   * Touching the Bot's browser while the Bot drives it: a press anywhere on it (its page, its address, back, forward, a
   * tab, +) or the wheel turned over it. Nothing there can act, and a person who tried took it for broken, so it asks
   * whether to take the wheel instead (`offerPrompt`, through `BrowserWindow`'s `offer`). Not while someone else holds
   * it (theirs to hand back), nor while it changes hands. The window's own controls that work without the wheel
   * (Close, Record, Take control) are above it and keep doing what they do.
   */
  const canOffer =
    !settled &&
    !startBlocked &&
    !wheelHere &&
    !someoneElse &&
    Boolean(control) &&
    !control?.transitioning;
  const offer = canOffer ? () => setOffering(true) : undefined;

  /** Asked when the browser is touched while the Bot drives it: take the wheel, or leave it with the Bot. */
  const offerPrompt = (
    <Dialog open={offering && canOffer} onOpenChange={setOffering}>
      <DialogContent
        className="computer-confirm"
        overlayClassName="bg-black/20 supports-backdrop-filter:backdrop-blur-sm"
      >
        <DialogHeader>
          <DialogTitle>Take control?</DialogTitle>
          <DialogDescription>
            {`${name ?? "The Bot"} has control of its browser right now. Take control to click, type and scroll in it. ${name ?? "The Bot"} waits until you hand it back.`}
          </DialogDescription>
        </DialogHeader>
        {controlProblem ? (
          <DialogBody className="mt-4">
            <p className="text-destructive text-sm" role="alert">
              {controlProblem}
            </p>
          </DialogBody>
        ) : null}
        <DialogFooter className="mt-4">
          <Button
            onClick={() => setOffering(false)}
            size="sm"
            variant="outline"
          >
            Not now
          </Button>
          <Button
            disabled={changingControl}
            onClick={async () => {
              if (await changeControl?.("take")) setOffering(false);
            }}
            size="sm"
          >
            Take control
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  /**
   * The way back to the conversation: at the far end of the browser's tabs, where a window keeps its own, in a live
   * view; over the picture of a turn that is over. The backdrop around a live view does nothing while the person is
   * driving, and without this, Escape was the only way out and nothing on screen said so.
   */
  const closeControl = (
    <Button
      ref={closeButton}
      onClick={close}
      aria-label="Close the Bot's screen"
      title="Close (Esc)"
      size="sm"
      variant="ghost"
    >
      <IconX data-icon="inline-start" aria-hidden />
      Close
    </Button>
  );

  /*
   * THE NEW DESIGN'S HEAD over the full-size computer (`#computerWindow .wHead`): whose computer it is, Screen and
   * Terminal between, then Record (where Learning offers it, drawn here by the toolbar that keeps its state) and Close.
   * Above the layer that offers the wheel, as the window's own controls are.
   */
  const windowHead = redesign ? (
    <div className={`computer-window-head ${ABOVE_THE_OFFER}`}>
      <span className="computer-window-who">
        <ChannelAvatar participantIds={[computerId]} size={24} />
        <span className="truncate">{name ?? "The Bot"}</span>
      </span>
      <Tabs
        onValueChange={(next) =>
          setWindowView(next === "terminal" ? "terminal" : "screen")
        }
        value={windowView}
      >
        <TabsList aria-label="Computer view" className="computer-window-tabs">
          <TabsTrigger value="screen">
            <IconDeviceDesktop data-icon="inline-start" />
            Screen
          </TabsTrigger>
          <TabsTrigger value="terminal">
            <IconTerminal2 data-icon="inline-start" />
            Terminal
          </TabsTrigger>
        </TabsList>
      </Tabs>
      <span className="computer-window-end">
        <span className="computer-window-record" ref={setRecordHost} />
        <Button
          ref={closeButton}
          onClick={close}
          aria-label="Close the Bot's screen"
          title="Close (Esc)"
          size="icon-sm"
          variant="ghost"
        >
          <IconX aria-hidden />
        </Button>
      </span>
    </div>
  ) : null;

  /**
   * A line under the browser's toolbar, only when it says what the toolbar can't: what the Bot asked the person to do
   * (while it asks, and once they hold the wheel for it), that someone else holds the wheel, or why the Bot's browser
   * could not be read.
   *
   * Who holds the wheel is the toolbar's to say, by Take control or Hand back, and the wheel changing hands is said
   * under that button. A press on the page while the Bot drives asks whether to take it (`offer`). A line repeating
   * all that ("You have control. Click and type on the page.", "The Bot has control. Take control to click, type or
   * scroll.") stood between the toolbar and the page every time the view opened, and said nothing new.
   *
   * Wrapped, never cut short: on a phone the reason, the one thing the person was handed the wheel to do, was cut off
   * after "Click and type on t…".
   */
  const wheelNotice = control?.transitioning ? null : driving ? (
    drivingReason || backToForm ? (
      <span className="text-muted-foreground">
        {drivingReason}
        {backToForm ? (
          <>
            {drivingReason ? " " : null}
            {backToForm}
          </>
        ) : null}
      </span>
    ) : null
  ) : someoneElse ? (
    <span className="text-muted-foreground">Someone else has control.</span>
  ) : control?.requested && !inCard ? (
    <span className="text-muted-foreground">
      <strong className="font-medium text-foreground">
        The Bot needs you.
      </strong>{" "}
      {reason}
    </span>
  ) : botBrowser.error && !botBrowser.data ? (
    <span className="text-destructive" role="alert">
      {loadFailure(
        botBrowser.error,
        "Couldn't load the Bot's browser. Close this and open it again.",
      )}
    </span>
  ) : null;

  const polledScreen = showScreen ? (
    <img
      src={`data:image/png;base64,${drawn.base64}`}
      alt="What the Bot is looking at"
      // Keep unexpected screenshot dimensions inside the reserved frame.
      className="absolute inset-0 h-full w-full object-contain opacity-100 transition-opacity duration-300 starting:opacity-0"
    />
  ) : null;

  /** Where the browser in the picture is, by host: the page drawn now, or the page a finished turn left it on. */
  const pageUrl = showScreen
    ? drawn?.url
    : settled
      ? knownPage?.url
      : undefined;
  const address = pageUrl ? addressParts(pageUrl) : null;

  /*
   * A TURN THAT IS OVER AND OPENED NO PAGE DRAWS NOTHING.
   *
   * The frame is reserved at the screen's shape so that a page still loading does not move the
   * conversation around it, and that is still what a running turn gets. A turn refused by a boundary,
   * stopped or failed has no page coming, and its reserved frame was a grey box the width of the
   * conversation between the Bot's sentence and its answer, saying only "This turn did not open a
   * page." The answer says what happened; the navigation's own line says it was tried (computer-tools).
   */
  const nothingOpened = settled && !knownPage?.url && keptFrame === null;
  if (nothingOpened) return null;

  return (
    <>
      {/* A container, so the status over the picture can be compact in the narrow side panel (a glimpse) and roomy
          where the card is wide in the conversation. */}
      <figure
        ref={previewRef}
        className="computer-tile @container overflow-hidden rounded-2xl border bg-background"
      >
        {/*
          The card read as a browser window: where it is, as an address bar says it (the site in ink, the rest of the
          address quieter), with a dot in the colour that means a Bot is acting while the picture is of the browser as
          it is now rather than of a turn that is over. With no page open, whose browser it is.
        */}
        {address || name ? (
          <figcaption className="computer-address flex h-8 items-center gap-2 border-b bg-sidebar px-3 text-xs">
            {address ? (
              <span className="flex min-w-0 flex-1 items-center gap-1.5">
                {address.secure ? (
                  <IconLock
                    aria-hidden="true"
                    className="size-3 shrink-0 text-muted-foreground"
                  />
                ) : (
                  <IconWorld
                    aria-hidden="true"
                    className="size-3 shrink-0 text-muted-foreground"
                  />
                )}
                <span className="min-w-0 truncate">
                  <span className="font-medium">{address.host}</span>
                  <span className="text-muted-foreground">{address.rest}</span>
                </span>
              </span>
            ) : (
              <span className="flex min-w-0 flex-1 items-center gap-1.5 font-medium">
                <ChannelAvatar participantIds={[computerId]} size={14} />
                {name}
              </span>
            )}
            {showScreen && !settled ? (
              <span
                aria-hidden="true"
                className="size-1.5 shrink-0 rounded-full bg-indigo-500 motion-safe:animate-pulse"
              />
            ) : null}
          </figcaption>
        ) : null}
        {/*
          The picture, and over its foot, while the Bot holds the wheel, a status with Take control: the one
          thing a person watching may want to do, on the thing they are watching. A sibling of the picture's button
          rather than inside it, because a control cannot sit inside another control.
        */}
        {/*
          A COMPUTER THIS PERSON MAY NOT SEE: the frame, at the screen's shape, and the one sentence that says so. No
          picture to open full size, no wheel to take, nothing starting (lib/computers/access.ts).
        */}
        {refused ? (
          <div className="relative bg-muted" style={frameStyle}>
            <span
              className="absolute inset-0 flex items-center justify-center p-4 text-center text-muted-foreground text-sm"
              role="status"
            >
              {COMPUTER_REFUSED_LINE}
            </span>
          </div>
        ) : (
          <div className="relative">
            {/* Inline preview remains in transcript; click opens a readable full-size view. */}
            <button
              type="button"
              onClick={openExpanded}
              ref={expandButton}
              /*
               * Opens whether or not there is a picture in it. It used to be disabled without one, and
               * the wheel is down there: a blank browser, a screen that had not arrived yet, or a
               * computer that could not be reached left a person with no way to take control at all —
               * the states where they most want it. With nothing to draw the full-size view shows these
               * same words, and the wheel below them.
               */
              className="relative block w-full cursor-pointer bg-muted"
              style={frameStyle}
              aria-label="Open the Bot's screen full size"
            >
              {polledScreen}

              {/* Whose hands are on it, said on the picture itself. Whose computer it is, the frame above says. */}
              {wheelHere && !bare ? (
                <span className="absolute right-2 bottom-2 rounded-full border bg-popover px-2.5 py-1 font-medium text-popover-foreground text-xs shadow-sm">
                  {underWay ?? "You have control"}
                </span>
              ) : null}

              {showScreen ? null : (
                <NothingToSee
                  blankBrowser={blankBrowser}
                  blocked={startBlocked}
                  inButton
                  onRetry={retry}
                  onTurnOn={turnOn}
                  owner={owner}
                  page={knownPage}
                  problem={shownProblem}
                  settled={settled}
                  waiting={waiting}
                />
              )}
            </button>
            {/*
            A computer on its way up: said over the tile, beside its button, so its status and bar reach a screen reader.
            It lets a press through to the button under it, which opens the full-size view, and sits clear of the wheel's
            strip at the tile's foot.
          */}
            {!showScreen &&
            !settled &&
            !startBlocked &&
            !shownProblem &&
            waiting === "starting" ? (
              <ComputerStarting
                className={`pointer-events-none absolute inset-0 ${stripShown ? "pb-14" : ""}`}
                owner={owner}
              />
            ) : null}
            {/*
            A computer that is off: said over the tile with Turn on, a button of its own, so beside the tile's button
            rather than in it. A press anywhere else on the tile still opens the full-size view under it.
          */}
            {!showScreen &&
            !settled &&
            !startBlocked &&
            !shownProblem &&
            waiting === "asleep" ? (
              <ComputerOff
                className={`pointer-events-none absolute inset-0 ${stripShown ? "pb-14" : ""}`}
                failed={turnOnFailed}
                onTurnOn={turnOn}
                owner={owner}
                turningOn={turningOn}
              />
            ) : null}
            {/*
            A computer that can't be reached, or has gone past the wait: said over the tile with Try again, a button of its
            own, so beside the tile's button rather than in it. There is no screen to drive, so no wheel under it either.
          */}
            {troubleShown && shownProblem ? (
              <ComputerTrouble
                className="absolute inset-0"
                onRetry={retry}
                recoverable={shownProblem.recoverable ?? true}
                retrying={retrying}
                said={shownProblem.said}
                title={shownProblem.title}
              />
            ) : null}
            {/*
            A computer refused a start: said over the tile, beside its button rather than in it, so the admin's way to
            Computers is a link that can be pressed. Compact, so the whole sentence and the link fit the tile.
          */}
            {!settled && startBlocked ? (
              <ComputerBlocked
                className="absolute inset-0 bg-background"
                compact
                refusal={startBlocked}
                title={`Can't start ${owner} computer`}
              />
            ) : null}
            {/* Nothing to take on a computer that was refused a start, or can't be reached: there is no screen to drive. */}
            {stripShown ? (
              // Solid, not frosted: a blur over a screen that keeps changing is redrawn with every frame of it.
              <div
                className="absolute inset-x-2 bottom-2 flex items-center justify-between gap-2 rounded-xl border bg-popover py-1.5 pr-1.5 pl-3 text-popover-foreground shadow-lg"
                data-slot="control-strip"
              >
                <span className="flex min-w-0 items-center gap-2 text-xs @sm:text-sm">
                  {control && !control.transitioning && !someoneElse ? (
                    <span className="hidden shrink-0 @sm:flex">
                      <ChannelAvatar participantIds={[computerId]} size={18} />
                    </span>
                  ) : null}
                  <span className="min-w-0 truncate">
                    {!control
                      ? "Checking who has control…"
                      : underWay
                        ? underWay
                        : control.transitioning
                          ? "Finishing the current action…"
                          : someoneElse
                            ? "Someone else has control."
                            : // Who holds the wheel, which is always true; whether it is acting right now, the page shows.
                              `${name ?? "The Bot"} has control`}
                  </span>
                </span>
                <ComputerControlButton
                  computerId={computerId}
                  onTakeControl={openExpanded}
                  prominent
                />
              </div>
            ) : null}
          </div>
        )}

        {/* The request reason appears above the always-available ownership controls. */}
        {!inCard && !bare && !driving && !settled && control?.requested ? (
          <div
            className={`flex items-start justify-between gap-3 border-t px-3 py-2 text-sm ${statusFill.warning}`}
          >
            <span>
              <strong className="font-medium">The Bot needs you.</strong>{" "}
              {reason}
            </span>
          </div>
        ) : null}

        {!inCard && !bare && !settled && control?.requested ? (
          <div className="px-3 pb-2 text-sm">
            <button
              type="button"
              className="underline"
              disabled={changingControl}
              onClick={() => void changeControl?.("cancel")}
            >
              Cancel request
            </button>
          </div>
        ) : null}
        {!settled && control?.transitioning ? (
          <p className="px-3 py-2 text-sm">
            {someoneElse
              ? "Finishing the Bot's current action…"
              : "Finishing the Bot's current action before giving you control…"}
          </p>
        ) : null}
        {/*
          The request's own interruption reason is written for the assistant, so the person gets
          their own sentence, and is only asked to act when the assistant is actually waiting on them.
        */}
        {!settled && control?.recoveryRequired ? (
          <p className="px-3 py-2 text-sm">
            The Computer stopped while you had control. Take control to check
            the page, then hand it back to the Bot.
          </p>
        ) : !settled && control?.request?.status === "interrupted" ? (
          <p className="px-3 py-2 text-sm text-muted-foreground">
            The Computer stopped before anyone took control. The Bot will ask
            again if it still needs you.
          </p>
        ) : null}
        {/*
          Secret values go directly to the page path and are never included in the conversation.
          Audit records that a secret was supplied, not the value.
        */}
        {control?.secretWanted ? (
          <form
            className="border-t bg-muted/40 px-3 py-2 text-sm"
            onSubmit={async (event) => {
              event.preventDefault();
              if (!secret || sendingSecret) return;
              setSendingSecret(true);
              watchUntil.current = Date.now() + SECRET_CONFIRM_MS;
              const result = await supplySecret(computerId, secret);
              setSendingSecret(false);
              // Clear even on failure so plaintext is not left in the DOM.
              setSecret("");
              setSecretProblem(result.ok ? null : (result.error ?? null));
              await refreshControl?.();
            }}
          >
            <label className="block" htmlFor="openbot-secret">
              <span className="font-medium">The Bot needs </span>
              <span>{control.secretWanted}</span>
            </label>
            <div className="mt-1.5 flex gap-2">
              <input
                id="openbot-secret"
                type="password"
                value={secret}
                onChange={(event) => setSecret(event.target.value)}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                placeholder="Never shown to the Bot"
                className="min-w-0 flex-1 rounded-md border bg-background px-2 py-1 text-sm"
              />
              <button
                type="submit"
                disabled={!secret || sendingSecret}
                className="shrink-0 rounded-md bg-primary px-3 py-1 text-xs font-medium text-primary-foreground disabled:opacity-50"
              >
                {sendingSecret ? "Sending…" : "Send to the page"}
              </button>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              This goes straight to the page. It isn't shown in the
              conversation, and the Bot never sees it.
            </p>
            {secretProblem ? (
              <p className="mt-1 text-xs text-destructive" role="alert">
                {failureSaid(secretProblem)}
              </p>
            ) : null}
          </form>
        ) : secretProblem ? (
          /*
            A send that failed because the request had already ended closes the box with it, and the
            reason went with the box: the person saw it vanish and nothing else. It stays here until
            the Bot asks again.
          */
          <p
            className="border-t bg-muted/40 px-3 py-2 text-sm text-destructive"
            role="alert"
          >
            {failureSaid(secretProblem)}
          </p>
        ) : null}

        {/*
          Holding the wheel stops the Bot until the person hands it back, and closing the full-size
          view never hands it back. So while they hold it, this line says so as plainly as "The Bot
          needs you" does: someone who closes the big view and moves on is not left with a Bot
          quietly waiting on them.
        */}
        {!bare && !settled && driving && !control?.transitioning ? (
          <div
            className={`flex flex-wrap items-center justify-between gap-2 border-t px-3 py-2 ${statusFill.warning}`}
          >
            {/* What is under way while a press of the wheel is going, as its button says (Handing back…). */}
            <span className="text-sm">
              {underWay ? (
                <strong className="font-medium">{underWay}</strong>
              ) : (
                <>
                  <strong className="font-medium">You have control.</strong>{" "}
                  {passkey
                    ? `${passkey} Open the screen to click and type.`
                    : "The Bot waits until you hand it back. Open the screen to click and type."}
                </>
              )}
            </span>
            <ComputerControlButton
              computerId={computerId}
              onTakeControl={openExpanded}
            />
          </div>
        ) : null}
      </figure>

      {/*
        Portalled to the body so fixed positioning is measured against the viewport, not containing
        panes. Opened from the Computer drawer on a phone it is a dialog nested in that one, so only
        one of them traps focus at a time, and closing it hands focus back to the drawer.
      */}
      <DialogPrimitive.Root
        open={expanded}
        onOpenChange={(next) => {
          if (!next) close();
        }}
      >
        <DialogPrimitive.Portal>
          {/*
           * Scrolls when the card is taller than the window (a narrow window, with Record under the screen), and the
           * card's auto margins centre it when it is not. Centring with justify-content instead put the card's top out
           * of reach above the window. A live view keeps only a thin margin: the window is for the Bot's browser.
           *
           * Focus starts on Close. A person who opened it to drive gets the keyboard on the screen once it connects
           * (LiveScreen's autoFocus), as before.
           */}
          <DialogPrimitive.Popup
            aria-label="The Bot's screen"
            initialFocus={closeButton}
            finalFocus={focusAfterClose}
            data-live={settled ? undefined : ""}
            className={`computer-window fixed inset-0 z-50 flex flex-col overflow-y-auto outline-none ${settled ? "p-2 sm:p-8" : "p-2 sm:p-4"}`}
          >
            {/*
                The dimmed app around the window: a click on it closes, as Close and Escape do, and
                while driving asks first whether to hand the wheel back, so a click that misses the
                page never throws the person out of it with the Bot left waiting. A turn that is over
                is always read-only, whoever is holding the live browser. It is a mouse shortcut only:
                Close is the way out a person can see and reach from the keyboard, as Escape is.
              */}
            <button
              type="button"
              onClick={close}
              aria-hidden
              tabIndex={-1}
              className={`fixed inset-0 bg-black/80 ${wheelHere ? "cursor-default" : "cursor-zoom-out"}`}
            />
            {/*
                A turn that is over is a card holding its picture, sized to its width. On a phone it
                takes the whole width but an 8px gutter: capped at 70vw inside the padding it was a
                thumbnail on a 390px screen.

                A live view is the Bot's browser itself, as a window over the app: no card around it.
                Its own frame carries whose browser it is, Take control, Record and Close
                (`BrowserWindow`, `BotBrowserBar`), and its page is as large as the window allows at its
                own shape. Never less than a screen a person can work in: in a short window it grows past
                it and the view scrolls.
              */}
            <div
              className={`relative m-auto flex w-full min-w-0 shrink-0 flex-col ${settled ? "rounded-2xl bg-background p-3 shadow-2xl ring-1 ring-black/5 sm:max-w-[70vw] sm:p-4 dark:ring-white/10" : "pointer-events-none min-h-[calc(100svh-1rem)] sm:min-h-[calc(100svh-2rem)] lg:h-[calc(100svh-2rem)]"}`}
            >
              {/*
                  The way back to the conversation, over a turn that is over. A live view has it in the
                  browser's own frame. Closing is what Escape does: it never hands the wheel back.
                */}
              {settled ? (
                <div className="mb-2 flex justify-end">{closeControl}</div>
              ) : null}
              <BrowserWindow
                live={!settled}
                botId={computerId}
                bar={barState}
                aspectRatio={pageRatio}
                minWidth={minWidth}
                onNavigated={() => screen.current?.focus()}
                head={settled ? undefined : (windowHead ?? undefined)}
                cover={
                  windowHead && !settled && windowView === "terminal" ? (
                    <ComputerTerminal computerId={computerId} />
                  ) : undefined
                }
                recordHost={windowHead ? recordHost : undefined}
                start={
                  windowHead ? null : name ? (
                    // `px-1` on the strip's 8px: the avatar starts 12px in, where the line under the toolbar does.
                    <span className="flex max-w-48 shrink-0 items-center gap-1.5 px-1 font-medium text-sm">
                      <ChannelAvatar participantIds={[computerId]} size={18} />
                      <span className="truncate">{name}</span>
                    </span>
                  ) : null
                }
                // `mr-1` on the strip's 8px: Close ends 12px in, where Take control and Hand back do under it.
                end={
                  windowHead ? null : (
                    <span className={`${ABOVE_THE_OFFER} mr-1`}>
                      {closeControl}
                    </span>
                  )
                }
                // A computer refused a start has no screen to take, and so nothing to record either.
                actions={
                  startBlocked ? (
                    <ComputerStopButton look="toolbar" stop={stop} />
                  ) : (
                    <>
                      <ComputerStopButton look="toolbar" stop={stop} />
                      <ComputerControlButton
                        computerId={computerId}
                        // Signed in: back to the conversation, where the Bot carries on (ChatGPT, Gemini, Chrome).
                        onSignedIn={() => setExpanded(false)}
                        pressedBeside={stop.stoppedAt}
                      />
                    </>
                  )
                }
                notice={wheelNotice}
                offer={offer}
              >
                {/*
                  Overlay uses the live socket; the inline card keeps low-cost polling. With no page
                  to draw it reserves the same frame and says the same thing the card does — the
                  wheel below is the reason this view opens at all in that state.
                */}
                <div
                  className={`relative min-h-0 ${settled ? "max-h-[75vh] overflow-auto rounded-xl bg-muted" : "w-full overflow-hidden"} ${showLiveScreen ? "bg-black" : settled ? "" : "bg-background"}`}
                >
                  {settled && drawn ? (
                    /*
                     * A record, opened larger. Not a window on the browser.
                     *
                     * Zooming a past turn used to mount the live stream and offer Take control, so
                     * the one gesture for looking closer at what a turn did was also the one that
                     * replaced it with whatever the Bot has open now. The kept frame exists to stop
                     * exactly that; its own zoom control was undoing it.
                     */
                    <div className="relative w-full" style={{ aspectRatio }}>
                      <img
                        alt="What this turn had open"
                        className="absolute inset-0 h-full w-full object-contain"
                        src={`data:image/png;base64,${drawn.base64}`}
                      />
                    </div>
                  ) : showLiveScreen ? (
                    <div
                      className="relative w-full"
                      style={{ aspectRatio: pageRatio }}
                    >
                      <LiveScreen
                        // The person opened this view to drive: taking control puts the keyboard on the screen.
                        autoFocus
                        ref={screen}
                        computerId={computerId}
                        driving={driving}
                        onPageRatio={setLivePageRatio}
                        onProblem={setStreamProblem}
                        onReconnecting={setReconnecting}
                        retryKey={retryKey}
                      />
                      {/*
                        A drop being retried, said quietly in a corner. The stream retries on its
                        own with a backoff, and the screen under it is usually back in a second;
                        covering it with the Retry panel made a routine reconnect look like a dead
                        one. The panel below is for when the retries have run out.
                      */}
                      {reconnecting && !streamProblem ? (
                        <span
                          role="status"
                          className="absolute top-2 left-2 rounded-full bg-black/60 px-2.5 py-1 font-medium text-white text-xs backdrop-blur-sm"
                        >
                          Reconnecting…
                        </span>
                      ) : null}
                      {/*
                        A live screen that ends reports why through `onProblem`, and this is the
                        branch that is mounted when it does. Without drawing it here the message
                        landed in `problem`, which only the sibling `NothingToSee` reads, so the
                        screen ended with the stale last frame frozen on the canvas and nothing said.
                      */}
                      {streamProblem ? (
                        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-background/85 p-4 text-center text-sm text-muted-foreground">
                          <span>{streamProblem}</span>
                          <button
                            type="button"
                            className="underline"
                            onClick={() => {
                              setStreamProblem(null);
                              setRetryKey((value) => value + 1);
                            }}
                          >
                            Retry
                          </button>
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    // A container, so a start or a problem drawn here is laid out for the room it has.
                    <div
                      className="@container relative w-full"
                      style={{ aspectRatio }}
                    >
                      <NothingToSee
                        blankBrowser={blankBrowser}
                        blocked={startBlocked}
                        onRetry={retry}
                        onTurnOn={turnOn}
                        owner={owner}
                        retrying={retrying}
                        turningOn={turningOn}
                        turnOnFailed={turnOnFailed}
                        page={knownPage}
                        problem={shownProblem}
                        settled={settled}
                        waiting={waiting}
                      />
                    </div>
                  )}
                </div>
              </BrowserWindow>
              {/*
                  A turn that is over: the wheel finishing an action is said under its picture. Nothing
                  else of the present is: a record does not get a steering wheel.
                */}
              {settled && control?.transitioning ? (
                <p className="mt-3 text-center text-sm">
                  {someoneElse
                    ? "Finishing the current action…"
                    : "Finishing the current action before giving you control…"}
                </p>
              ) : null}
            </div>
            {/* Over the Bot's screen, which is a dialog itself. */}
            {leavePrompt}
            {offerPrompt}
          </DialogPrimitive.Popup>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>
    </>
  );
}
