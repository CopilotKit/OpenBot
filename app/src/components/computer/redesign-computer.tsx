import { useQuery } from "@tanstack/react-query";
import {
  type ReactElement,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from "react";
import { openComputerSettings } from "@/components/bot-settings/open-bot-settings";
import {
  IconAdjustmentsHorizontal,
  IconArrowsMaximize,
  IconChevronRight,
  IconDeviceDesktop,
} from "@/components/icons";
import { GalleryMarkdown } from "@/components/gallery/markdown";
import { lazyPanelView } from "@/components/redesign-shell/side-panel/lazy-view";
import {
  type SidePanel,
  useSidePanel,
  useSidePanelIfAny,
} from "@/components/redesign-shell/side-panel/side-panel";
import { SwapLabel } from "@/components/swap-label";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { agentQueryOptions } from "@/lib/agents/queries";
import { currentRequestId, pointsAtPanel } from "@/lib/computers/browser-wait";
import { waitingReason } from "@/lib/computers/control";
import {
  type PanelView,
  showComputerView,
  watchComputer,
} from "@/lib/computers/panel-view";
import { readScreenshot } from "@/lib/computers/screen";
import {
  COMPUTER_STATE_WORDS,
  WHEEL_CHANGING_WORDS,
} from "@/lib/computers/state-words";
import { useComputerControl } from "@/lib/computers/use-control";
import { waitAfterFailure } from "@/lib/failure-wait";
import { finishAttributes } from "@/lib/finish";
import { INBOX_WORDS } from "@/lib/inbox/words";
import { useSwapPress } from "@/lib/swap-press";
import { PANEL_PRIMARY_ID, useWho } from "./panel-control";
import { useComputerInUse } from "./use-computer-in-use";

/**
 * THE COMPUTER IN THE NEW DESIGN: its side panel and the panel's head buttons, the request card in the conversation,
 * and the heading's button that opens the panel. The block under the panel's screen is panel-control.tsx.
 *
 * WATCHING NEVER TAKES. Opening the panel, Expand, Open computer and the request card's picture only show the screen
 * (`watchComputer`). The wheel changes hands only on Take control, Control computer or Hand back, each sending the id
 * of the request it was drawn for, so a press on a surface left over from an ended request does nothing
 * (`currentRequestId`, and the control store's own check).
 *
 * NOTHING OPENS ITSELF. The panel opens on a press (the heading's button, a card, a command clicked in the chat), never
 * from an effect: a Bot asking for the person badges the button and puts its card in the conversation, and opening a
 * viewer for it is the person's choice. ChatGPT's agent pauses and asks the person to take over in the chat, and goes
 * on once they hand back (help.openai.com/en/articles/11752874).
 */

/** What opens the computer panel: which Bot's, and from where. */
export type OpenComputer = {
  botId: string;
  /** The Bot's name, for the screen's labels. */
  name?: string;
  /** The conversation it was opened from, or null. */
  chat?: string | null;
  /** Open on the screen or the terminal. Left out, the panel follows the Bot. */
  view?: PanelView;
};

/** The panel's name in the side panel's way back. */
export const COMPUTER_PANEL = "computer";

/**
 * The computer's screen and terminal, loaded when the panel may be opened (lazy-view.ts), not with
 * the request card every conversation can draw: they bring Windows computers' own page with them.
 */
const ComputerViewPanel = lazyPanelView(
  () => import("./computer-panel"),
  "ComputerViewPanel",
);

/** Open the computer panel in `panel`. */
function openIn(
  panel: Pick<SidePanel, "open">,
  { botId, name, chat = null, view }: OpenComputer,
) {
  // A view asked for is kept until the panel mounts and takes it (`takeRequestedView`).
  if (view) showComputerView(botId, view);
  panel.open(
    { name: COMPUTER_PANEL, view: null, chat, bot: botId },
    "Computer",
    <ComputerViewPanel agentId={botId} name={name} />,
    { actions: <ComputerPanelActions botId={botId} /> },
  );
}

/**
 * Open a Bot's computer in the side panel. For a press only: never call it from an effect. Stable for the panel it was
 * made in.
 */
export function useOpenComputerPanel(): (open: OpenComputer) => void {
  const panel = useSidePanel();
  return useCallback((open: OpenComputer) => openIn(panel, open), [panel]);
}

/**
 * {@link useOpenComputerPanel} where the new design's frame is, else null, for a screen drawn in both designs: the
 * conversation, whose head and clicked commands open the computer in the side panel in the new design and in its own
 * pane in today's.
 */
export function useComputerPanelOpener():
  | ((open: OpenComputer) => void)
  | null {
  const panel = useSidePanelIfAny();
  return useMemo(
    () => (panel ? (open: OpenComputer) => openIn(panel, open) : null),
    [panel],
  );
}

/** One icon button in the panel's head, named by its tooltip too. */
function HeadButton({
  label,
  button,
}: {
  label: string;
  button: ReactElement;
}) {
  return (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

/** The computer panel's own head buttons: its settings, and Expand, which opens the screen full size to watch. */
export function ComputerPanelActions({ botId }: { botId: string }) {
  const panel = useSidePanel();
  return (
    <span className="computer-head-actions">
      <HeadButton
        label="Computer settings"
        button={
          <Button
            aria-label="Computer settings"
            // Bot settings' Computer settings, in this panel, with Back to the computer (as the design's `device:settings`).
            onClick={() =>
              openComputerSettings(panel, {
                botId,
                chatId: panel.current?.chat ?? null,
              })
            }
            size="icon"
            variant="ghost"
          >
            <IconAdjustmentsHorizontal aria-hidden />
          </Button>
        }
      />
      <HeadButton
        label="Expand computer"
        button={
          <Button
            aria-label="Expand computer"
            onClick={() => watchComputer(botId)}
            size="icon"
            variant="ghost"
          >
            <IconArrowsMaximize aria-hidden />
          </Button>
        }
      />
    </span>
  );
}

/** How often the request card's picture of the screen is read again while it is on screen. */
const THUMBNAIL_EVERY_MS = 4000;

/** The request card's small picture of the Bot's screen and its host: read, never woken, drawn for the eye only. */
function useThumbnail(
  botId: string,
  on: boolean,
): { frame: string | null; host: string | null } {
  const [shown, setShown] = useState<{
    frame: string | null;
    host: string | null;
  }>({ frame: null, host: null });
  useEffect(() => {
    if (!on) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let failures = 0;
    const read = async () => {
      const answer = await readScreenshot(botId);
      if (stopped) return;
      if (answer.frame)
        setShown({
          frame: answer.frame.base64,
          host: hostOf(answer.frame.url),
        });
      // A read that failed waits at least the app's one rule for it (doubled, never sooner than a
      // 429's Retry-After, lib/failure-wait.ts).
      failures = "thrown" in answer ? failures + 1 : 0;
      const wait =
        "thrown" in answer
          ? (waitAfterFailure(answer.thrown, failures, THUMBNAIL_EVERY_MS) ??
            THUMBNAIL_EVERY_MS)
          : THUMBNAIL_EVERY_MS;
      timer = setTimeout(read, wait);
    };
    void read();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [botId, on]);
  return shown;
}

/** The host a page is on, for the card's small line above its title. Nothing for a blank tab. */
function hostOf(url: string | undefined): string | null {
  if (!url || url === "about:blank") return null;
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
}

/**
 * THE BOT ASKING FOR THE PERSON, in the conversation, in the new design: where (the site, or the computer), what it
 * needs, a picture of its screen with View the computer, and Control computer with Cancel request (or, once the
 * person holds the wheel, Open computer with Hand back).
 *
 * With this Bot's computer already open in the side panel, a request still waiting for the person is one line that
 * points at the panel, where the same request is answered. Not once they hold the wheel: the Bot waits on them then,
 * and the conversation says so with Hand back, in the Bot's own conversation and a job's alike. FOUND ON STAGING
 * (1 Jan 2027): with the panel open, a job's step that waited for the person read only "You have control", so nothing
 * in the chat said the Bot was waiting, or how to let it go on. ChatGPT's agent says in the chat that it waits for the
 * person to take back control (help.openai.com/en/articles/11752874).
 */
export function ComputerRequestCard({
  botId,
  toolCallId,
  reason,
}: {
  botId: string;
  toolCallId: string | undefined;
  reason: string | undefined;
}) {
  const { control, busy, changing, turnedAt, change, someoneElse, problem } =
    useComputerControl(botId);
  const bot = useQuery(agentQueryOptions(botId)).data;
  const who = useWho(botId, bot?.name);
  const panel = useSidePanelIfAny();
  const holding = control?.holder === "human" && !someoneElse;
  /*
   * Each of the card's two places turns into another action once the person holds the wheel (Control computer into
   * Open computer, Cancel request into Hand back) and back: one gate for each place (shared/swap-press.ts), so a second
   * click never lands on what the first one turned it into. Busy from the press until the wheel answers.
   */
  const first = useSwapPress(holding ? "open" : "take", {
    pending: busy,
    turnedAt,
  });
  const second = useSwapPress(holding ? "release" : "cancel", {
    pending: busy,
    turnedAt,
  });
  const underWay = changing ? WHEEL_CHANGING_WORDS[changing] : null;
  const requestId = currentRequestId(control?.request, toolCallId);
  const asked = waitingReason(control) ?? reason?.trim();
  const thumbnail = useThumbnail(botId, true);
  const inPanel =
    panel?.current?.name === COMPUTER_PANEL && panel.current.bot === botId;
  // The Bot's saved finish; until its record is read, none (the page's own).
  const finish = bot ? finishAttributes(bot.avatarSeed, bot.finish) : {};

  const openPanel = () => {
    if (panel && !inPanel) openIn(panel, { botId, name: who });
  };
  /** View the computer: its panel, and the screen full size while the person holds the wheel. Never a take. */
  const view = () => {
    openPanel();
    if (holding || !panel) watchComputer(botId);
  };

  if (pointsAtPanel(inPanel, holding))
    return (
      <button
        className="computer-aside-link"
        data-help-request={toolCallId}
        onClick={() => document.getElementById(PANEL_PRIMARY_ID)?.focus()}
        type="button"
        {...finish}
      >
        <IconDeviceDesktop aria-hidden />
        <span>{COMPUTER_STATE_WORDS.waiting}</span>
        <IconChevronRight aria-hidden />
      </button>
    );

  return (
    <section
      aria-label={`Computer request from ${who}`}
      className="computer-request"
      data-help-request={toolCallId}
      {...finish}
    >
      <div className="computer-request-row">
        <div className="computer-request-copy">
          <div className="computer-request-meta">
            <IconDeviceDesktop aria-hidden />
            {thumbnail.host ?? "Computer"}
          </div>
          <h3>
            {underWay ??
              (holding ? COMPUTER_STATE_WORDS.held : `${who} needs you`)}
          </h3>
          {/* What the Bot needs, in its words: drawn as the chat draws its reply, a list a list. */}
          {holding || !asked ? (
            <p>
              {holding
                ? `${who} will wait until you hand the computer back.`
                : `${who} asked you to take over its browser.`}
            </p>
          ) : (
            <GalleryMarkdown className="card-words computer-request-asked">
              {asked}
            </GalleryMarkdown>
          )}
        </div>
        <div className="computer-thumbnail">
          {thumbnail.frame ? (
            <img
              alt=""
              aria-hidden
              src={`data:image/png;base64,${thumbnail.frame}`}
            />
          ) : null}
          <button
            aria-label="View the computer"
            onClick={view}
            title="View the computer"
            type="button"
          >
            <IconArrowsMaximize aria-hidden />
          </button>
        </div>
      </div>
      {problem ? (
        <p className="computer-control-problem" role="alert">
          {problem}
        </p>
      ) : null}
      {someoneElse ? null : (
        <div className="computer-request-choices">
          {holding ? (
            <>
              <Button
                className="computer-button"
                data-primary=""
                {...first.button}
                onClick={() => first.press(view)}
                size="sm"
              >
                Open computer
              </Button>
              <Button
                className="computer-button"
                data-quiet=""
                {...second.button}
                disabled={second.button.disabled || !control?.request?.id}
                onClick={() =>
                  second.press(() => change?.("release", control?.request?.id))
                }
                size="sm"
                variant="ghost"
              >
                <SwapLabel
                  busy={second.busy && changing === "release"}
                  busyWords={WHEEL_CHANGING_WORDS.release}
                >
                  Hand back
                </SwapLabel>
              </Button>
            </>
          ) : (
            <>
              <Button
                className="computer-button"
                data-primary=""
                {...first.button}
                disabled={
                  first.button.disabled || !requestId || control?.transitioning
                }
                onClick={() =>
                  first.press(async () => {
                    if (!(await change?.("take", requestId))) return;
                    openPanel();
                    watchComputer(botId);
                  })
                }
                size="sm"
              >
                <SwapLabel
                  busy={first.busy && changing === "take"}
                  busyWords={WHEEL_CHANGING_WORDS.take}
                >
                  Control computer
                </SwapLabel>
              </Button>
              <Button
                className="computer-button"
                data-quiet=""
                {...second.button}
                disabled={
                  second.button.disabled || !requestId || control?.transitioning
                }
                onClick={() =>
                  second.press(() => change?.("cancel", requestId))
                }
                size="sm"
                variant="ghost"
              >
                <SwapLabel
                  busy={second.busy && changing === "cancel"}
                  busyWords={WHEEL_CHANGING_WORDS.cancel}
                >
                  Cancel request
                </SwapLabel>
              </Button>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * The conversation heading's way into the computer, in the new design: opens and closes the panel on a press, with a
 * dot when the computer wants the person and a quieter one while the Bot is using it. A request never opens anything
 * by itself: no effect here calls the opener.
 */
export function ComputerPanelButton({
  botId,
  name,
  chat = null,
}: {
  botId: string;
  name?: string;
  chat?: string | null;
}) {
  const panel = useSidePanel();
  const { control, someoneElse } = useComputerControl(botId);
  const inUse = useComputerInUse(botId);
  const open =
    panel.current?.name === COMPUTER_PANEL && panel.current.bot === botId;
  const needsYou = Boolean(
    control &&
      (control.requested ||
        (control.holder === "human" && !someoneElse) ||
        control.recoveryRequired ||
        control.secretWanted !== undefined),
  );
  return (
    <Button
      // `#openComputer`: aria-controls the side panel, expanded while it shows this Bot's computer.
      aria-controls={open ? "side-panel" : undefined}
      aria-expanded={open}
      aria-label={open ? "Close computer" : "Open computer"}
      className="computer-heading-button"
      data-computer-button=""
      onClick={() =>
        open ? panel.close() : openIn(panel, { botId, name, chat })
      }
      size="icon"
      variant="ghost"
    >
      <IconDeviceDesktop aria-hidden />
      {needsYou ? (
        <span aria-label={INBOX_WORDS.input} data-dot="needs-you" role="img" />
      ) : inUse ? (
        <span aria-label="In use" data-dot="in-use" role="img" />
      ) : null}
    </Button>
  );
}
