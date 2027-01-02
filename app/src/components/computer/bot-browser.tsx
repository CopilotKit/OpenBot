import type { BotBrowserApiState } from "@openbot/shared/bot-browser";
import { RECORDER_COLLECTS_SHORT } from "@openbot/shared/recorder-disclosure";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useId, useState } from "react";
import { createPortal } from "react-dom";
import {
  AddressBar,
  ClearBrowserDialog,
  latest,
  shownAddress,
  TabPanel,
  TabStrip,
  useClearBrowserData,
  useOpenedTab,
} from "@/components/browser/browser-bar";
import {
  NarrationNotice,
  NarrationSwitch,
} from "@/components/browser/narration";
import {
  type NarrationChoice,
  NarrationChoiceDialog,
  useNarrationChoice,
} from "@/components/browser/narration-choice";
import {
  narrationLanguage,
  RecordingBar,
  StoppedIcon,
  stoppedSentence,
  TEACH_WORDS,
  useRecordingWith,
} from "@/components/browser/recording";
import { useNarration } from "@/components/browser/use-narration";
import { buttonVariants } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  botBrowserTabsMutationOptions,
  clearBotBrowserMutationOptions,
  navigateBotBrowserMutationOptions,
  sendBotBrowserNarration,
  startBotBrowserRecordingMutationOptions,
  stopBotBrowserRecordingMutationOptions,
} from "@/lib/bot-browser/mutations";
import { useComputerControl } from "@/lib/computers/use-control";
import { useOffersBotBrowserLogs } from "@/lib/deployment/queries";
import { useLearningOffered } from "@/lib/learning/queries";
import { failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";
import { DevToolsButton, DevToolsPanel } from "./bot-browser-dev-tools";

/*
 * A BOT'S BROWSER, WORKED BY A PERSON (`shared/bot-browser.ts`): the bar above the Bot's screen, with Record at its
 * end, where a browser keeps its own actions.
 *
 * Both are the person's own browser's, shared rather than copied (`components/browser`), so a Bot's browser reads as
 * the same browser the Browser page shows, Record included (`RecordingBar`). What differs is the wheel: the bar and
 * Record act only for the person who holds it (`mine`, the server's verdict), and only that person is ever recorded.
 */

/**
 * Tabs, back, forward, reload and the address, above the Bot's screen (`children`), which is the tabs' panel with the
 * address. Live for the person holding the wheel; while the Bot (or someone else) holds it, it shows where the Bot is,
 * and nothing in it acts.
 *
 * Shown over the app as a window of its own, the browser carries the window's own controls in its frame: whose
 * browser it is at the start of the tabs' row (`start`), the way out at its end (`end`), Take control after Record
 * (`actions`), and a line under the toolbar when there is something to say that the toolbar doesn't (`notice`).
 *
 * Until the Bot's browser has first answered (`state` undefined) there are no tabs or address, only a plain top row
 * with those controls over the screen: and the screen keeps its place in the tree when the bar arrives, so its live
 * stream is not opened a second time.
 *
 * `onNavigated` is told when an address typed in the bar goes, so the keyboard can go back to the page, as Chrome's
 * address bar gives it to the page it opens (the person's own browser does the same, browser-screen.tsx).
 */
export function BotBrowserBar({
  botId,
  state,
  onNavigated,
  start,
  end,
  actions,
  notice,
  recordHost,
  children,
}: {
  botId: string;
  state: BotBrowserApiState | undefined;
  onNavigated?: () => void;
  /** Where Record is drawn instead of the toolbar's end: the new design's window head. Its state stays here. */
  recordHost?: HTMLElement | null;
  /** At the start of the tabs' row: whose browser this is. */
  start?: ReactNode;
  /** At the far end of the tabs' row: the way out. */
  end?: ReactNode;
  /** After Record in the toolbar: Take control. */
  actions?: ReactNode;
  /** A line under the toolbar: what the Bot asked for, or why the wheel can't be had, when there is one. */
  notice?: ReactNode;
  children: ReactNode;
}) {
  const tabs = useMutation(botBrowserTabsMutationOptions(queryClient, botId));
  const navigate = useMutation(
    navigateBotBrowserMutationOptions(queryClient, botId),
  );
  const clear = useMutation(clearBotBrowserMutationOptions(queryClient, botId));
  const clearing = useClearBrowserData(clear);
  // Developer tools: offered where the server keeps the browser's log, open until the person closes them.
  const offersDevTools = useOffersBotBrowserLogs();
  const [devTools, setDevTools] = useState(false);
  const ids = useId();
  const active = state?.tabs.find((tab) => tab.active);
  const newTab = useOpenedTab(active?.id);
  const live = state ? state.mine && state.open : false;
  // A refusal belongs to the person who asked while they could. Once the wheel has gone, the bar is the Bot's and the
  // sentence about the person's last request is not news.
  const asked = live
    ? [
        { error: tabs.error, at: tabs.submittedAt },
        { error: navigate.error, at: navigate.submittedAt },
      ]
    : [];
  return (
    <>
      {state ? (
        <TabStrip
          ids={ids}
          tabs={state.tabs}
          disabled={!live}
          onActivate={(tabId) => tabs.mutate({ action: "activate", tabId })}
          onClose={(tabId, closed) =>
            tabs.mutate(
              { action: "close", tabId },
              closed ? { onSuccess: closed } : undefined,
            )
          }
          onNew={() =>
            tabs.mutate({ action: "new" }, { onSuccess: newTab.opened })
          }
          start={start}
          end={end}
        />
      ) : (
        // The tabs' row before there are tabs: the window's own controls, in the frame's colour.
        <div className="flex min-w-0 flex-wrap items-center gap-2 border-border border-b bg-sidebar px-2 py-1.5">
          {start}
          <span className="min-w-0 flex-1" />
          <span className="relative z-20 flex items-center gap-2">
            {actions}
            {end}
          </span>
        </div>
      )}
      {/* Not min-h-0: the screen inside keeps its floor, and the window grows past it rather than clip it. */}
      <TabPanel
        active={active}
        className="flex flex-1 flex-col"
        ids={ids}
        tabs={state !== undefined}
      >
        {state ? (
          <BotToolbar
            actions={actions}
            asked={asked}
            botId={botId}
            notice={notice}
            recordHost={recordHost}
            state={state}
            address={
              <AddressBar
                // A new tab, switching to one, or the wheel changing hands starts the bar again from the tab's own
                // address: an address half typed before the wheel went is not where the browser is when it comes back.
                key={`${active?.id ?? "none"}:${state.mine}`}
                className="min-w-64 flex-1 border-b-0"
                address={shownAddress(active)}
                disabled={!state.open || !active}
                readOnly={!state.mine}
                // Clicked into while the Bot drives, the bar says why nothing types, rather than look broken.
                readOnlyHint="Take control to type an address"
                focus={newTab.focus}
                onFocused={newTab.onFocused}
                onGo={(url) => {
                  navigate.mutate({ url });
                  // Away to the page, as Chrome's address bar does: the next keys are for the page that opens.
                  onNavigated?.();
                }}
                onMove={(action) => navigate.mutate({ action })}
                // Only for the person holding the wheel, so the browser is never wiped under the Bot. Open or closed:
                // its data is there either way, and a running recording of theirs is ended by the clear itself.
                clear={{ disabled: !state.mine, ask: clearing.ask }}
                end={
                  offersDevTools ? (
                    <DevToolsButton
                      onToggle={() => setDevTools((open) => !open)}
                      open={devTools}
                    />
                  ) : undefined
                }
              />
            }
          />
        ) : notice ? (
          <div className={NOTICE}>{notice}</div>
        ) : null}
        {children}
        {/* Under the Bot's screen, as a browser docks its developer tools under the page. */}
        {state && offersDevTools && devTools ? (
          <DevToolsPanel
            botId={botId}
            onClose={() => setDevTools(false)}
            tabId={state.open ? active?.id : undefined}
          />
        ) : null}
      </TabPanel>
      {/* Over the Bot's screen, which is a dialog itself. */}
      <ClearBrowserDialog
        clear={clear}
        open={clearing.asking}
        onOpenChange={clearing.setAsking}
        stacked
      />
    </>
  );
}

/**
 * THE PERSON'S RECORDINGS IN A BOT'S BROWSER, as this page saw them run, kept outside any component so closing and
 * opening the Bot's screen again does not forget them.
 *
 * Not who a recording belonged to: the computer says that (`lastStoppedBy`), so a reload says the same. What only this
 * page knows is how one it saw running ended: Stop pressed here, or the computer ending it as the wheel left the person,
 * which the panel says in so many words. One this page never saw running is reported plainly.
 */
type MyRecording = {
  title: string;
  /** Whether the person pressed Stop on it here, rather than the computer ending it as the wheel left them. */
  stoppedHere: boolean;
};
const MY_RECORDINGS = new Map<string, MyRecording>();
/** Per Bot: the person's recording seen running last, until a report names it or another recording starts. */
const LAST_SEEN_RUNNING = new Map<string, string>();
const recordingKey = (botId: string, recordingId: string) =>
  `${botId}\n${recordingId}`;

/** What the panel says when a recording of the person's ended without Stop, while they no longer hold the wheel. */
const ENDED_WITH_THE_WHEEL =
  "The recording ended when control went back to the Bot.";

/**
 * Record and Stop for the Bot's browser, for the person holding the wheel, from the Recorder's report and the server's
 * verdicts in `state`. Narration goes to the Bot's browser's own route.
 */
function useBotRecording(
  botId: string,
  state: BotBrowserApiState,
  choice: NarrationChoice,
  hooks: {
    beforeStop: () => Promise<void>;
    answered: (narrate: boolean) => void;
  },
) {
  const recorder = state.recorder;
  const running = recorder !== undefined && recorder.phase !== "idle";
  const runningId =
    running && state.recordingIsMine ? recorder.recordingId : undefined;
  /*
   * Written during render, as the computer view keeps the turns it has seen: idempotent, and it has to be in hand in
   * the same render that reads it, or the render after a recording ends would not know it was the person's.
   */
  if (runningId) {
    const key = recordingKey(botId, runningId);
    MY_RECORDINGS.set(key, {
      title: recorder?.title ?? "",
      stoppedHere: MY_RECORDINGS.get(key)?.stoppedHere ?? false,
    });
    LAST_SEEN_RUNNING.set(botId, runningId);
  } else if (running) {
    // Someone else's recording: whatever the person's last one was, this is newer.
    LAST_SEEN_RUNNING.delete(botId);
  }

  // The same store the wheel's own button reads, so this says what the row above it says.
  const { someoneElse } = useComputerControl(botId);
  const recording = useRecordingWith({
    recorder,
    waiting: !state.mine
      ? someoneElse
        ? "Someone else has control."
        : "Take control to record."
      : !state.open
        ? "The Bot's browser isn't open."
        : null,
    start: startBotBrowserRecordingMutationOptions(queryClient, botId),
    stop: stopBotBrowserRecordingMutationOptions(queryClient, botId),
    choice,
    ...hooks,
  });

  const last = recording.stopped;
  /*
   * The person's own, by the computer's word, and never a guess: a person not known yet is told nothing rather than
   * told another person's recording went to their Learning space.
   */
  const me = useQuery(currentUserQueryOptions()).data?.id;
  const mine =
    last !== undefined && me !== undefined && state.lastStoppedBy === me;
  const seenEnding = last
    ? MY_RECORDINGS.get(recordingKey(botId, last.recordingId))
    : undefined;
  if (last && LAST_SEEN_RUNNING.get(botId) === last.recordingId)
    LAST_SEEN_RUNNING.delete(botId);
  const seen = running ? undefined : LAST_SEEN_RUNNING.get(botId);
  /**
   * A recording of the person's that ended with no report of it: the Bot's browser restarted under it, and the
   * Recorder that reports now never saw it. It still ended, which is what the person is told.
   */
  const unreported = seen
    ? MY_RECORDINGS.get(recordingKey(botId, seen))
    : undefined;

  return {
    ...recording,
    /** Another person's recording is running: the panel says only that someone is recording. */
    theirs: running && !state.recordingIsMine,
    /** The person's recording Stop ended last, or the computer did as the wheel left them, with what it held. */
    stopped: mine ? last : undefined,
    /** The computer ended it as the wheel left them, while this page watched it run. */
    endedWithoutStop: seenEnding ? !seenEnding.stoppedHere : false,
    unreported,
    /*
     * A Stop the server refused once the recording had already ended (the wheel went back as it was pressed) is not
     * a failure: the panel says the recording ended. Only a refusal while it is still running is shown.
     */
    error:
      recording.startError ?? (runningId ? recording.stopError : null) ?? null,
    async stop() {
      if (runningId) {
        const key = recordingKey(botId, runningId);
        const known = MY_RECORDINGS.get(key);
        if (known) MY_RECORDINGS.set(key, { ...known, stoppedHere: true });
      }
      await recording.stop();
    },
  };
}

/**
 * The toolbar under the tabs: the address (`address`), and Record at its end; under it, what a recording just did, and
 * the refusal of whatever the person asked last (`asked`, the bar's own requests, and Record's).
 *
 * Record is the person's own browser's (`RecordingBar`): one button, and a small popover to name the task and say
 * whether to narrate; while it runs, the toolbar holds its name, its time and Stop. Only while the person holds the
 * wheel, so only they are recorded, never the Bot; the recording goes to their own Learning space, as the Recorder's
 * do from any browser.
 *
 * Narration is the person's own choice, the one their account keeps for every browser they record in (the Browser page
 * asks the same question and reads the same answer): asked before their first recording, the microphone closed until
 * they say yes, and their speech turned into text on their own computer.
 *
 * Mounted for as long as the bar is, so a recording, and the narration listening to it, outlive the popover closing.
 */
function BotToolbar({
  botId,
  state,
  address,
  asked,
  actions,
  notice,
  recordHost,
}: {
  botId: string;
  state: BotBrowserApiState;
  address: ReactNode;
  asked: { error: Error | null; at: number }[];
  actions?: ReactNode;
  notice?: ReactNode;
  recordHost?: HTMLElement | null;
}) {
  const language = narrationLanguage();
  const learning = useLearningOffered();
  const listening =
    state.recordingIsMine && state.recorder?.phase === "recording";
  const choice = useNarrationChoice();
  const narration = useNarration({
    listening,
    language,
    chosen: choice.narration === "on",
    send: (post) => sendBotBrowserNarration(botId, post),
  });
  const recording = useBotRecording(botId, state, choice, {
    beforeStop: narration.finish,
    // A yes on the narration question is the person's click: narration turns on with it, asking the browser for its
    // speech recognition on their computer while the click still counts.
    answered: (narrate) => {
      if (narrate) narration.setOn(true);
    },
  });
  /** Why a recording of the person's ended that Stop did not end: the wheel going back, as a rule. */
  const ended = state.mine ? "The recording ended." : ENDED_WITH_THE_WHEEL;
  const failure = latest([
    ...asked,
    { error: recording.error, at: recording.failedAt },
  ]);
  /*
   * Recording teaches Learning: where the organization has no Learning there is no Record at all. Where the Bots share
   * one computer, so another Bot could read the person's Recorder connection, it is refused.
   */
  const record = !learning ? null : state.recordRefused ? (
    <RecordRefused reason={state.recordRefused} />
  ) : recording.theirs ? (
    <span className="text-muted-foreground text-sm">Someone is recording</span>
  ) : (
    // Quiet beside the wheel's button, the action this toolbar is for: two solid buttons side by side, Record and Hand
    // back, were the loudest thing over the Bot's page.
    <RecordingBar recording={recording} variant="ghost" words={TEACH_WORDS}>
      {/*
        Narration is always offered where Record is, with the wheel or without: the switch only keeps the person's
        choice. Their microphone opens only while their own recording runs, which takes the wheel.
      */}
      <NarrationSwitch
        narration={narration}
        recording={recording.phase !== "idle"}
        onChange={(on) => {
          narration.setOn(on);
          choice.choose(on);
        }}
      />
      {/* What the Recorder keeps, said before Record, quieter than what to do. */}
      {recording.phase === "idle" ? (
        <p className="text-pretty text-muted-foreground text-xs leading-relaxed">
          {RECORDER_COLLECTS_SHORT}
        </p>
      ) : null}
    </RecordingBar>
  );
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-2 border-border border-b bg-background pr-3">
        {address}
        {/* Record and Take control work without the wheel: above the layer that offers it (computer-view.tsx). */}
        <div className="relative z-20 ml-auto flex items-center gap-2 py-1.5 pl-2">
          {/* In the new design Record is in the window's head; its state, and a recording, stay with this toolbar. */}
          {recordHost ? createPortal(record, recordHost) : record}
          {actions}
        </div>
      </div>
      {notice ? <div className={NOTICE}>{notice}</div> : null}
      {/*
        Whether the person's microphone is open, said in so many words while their recording runs, as their own
        browser says it; before one only to say there is no microphone, so nobody narrates to nothing.
      */}
      {state.mine &&
      !recording.theirs &&
      (recording.phase !== "idle" || narration.noMicrophone) ? (
        <NarrationNotice
          className="border-b bg-background px-3 py-1.5 text-xs"
          language={language}
          narration={narration}
        />
      ) : null}
      {recording.unreported ? (
        <p className={NOTICE} role="status">
          <span className="min-w-0">
            “{recording.unreported.title}”: {ended}
          </span>
        </p>
      ) : recording.stopped ? (
        <p className={NOTICE} role="status">
          <StoppedIcon
            stopped={recording.stopped}
            className="size-4 shrink-0"
          />
          <span className="min-w-0">
            {recording.endedWithoutStop ? `${ended} ` : null}
            {stoppedSentence(recording.stopped)}
          </span>
        </p>
      ) : null}
      {failure ? (
        <p
          className="border-b border-border px-3 py-2 text-destructive text-sm"
          role="alert"
        >
          {failureSaid(failure)}
        </p>
      ) : null}
      <NarrationChoiceDialog {...recording.question} />
    </>
  );
}

/** A line under the toolbar saying what a recording just did, as the person's own browser says it. */
const NOTICE =
  "flex items-center gap-2 border-b border-border bg-background px-3 py-2 text-sm";

/** Record where the computer won't record: the button, and why, said where Record would ask for the task. */
function RecordRefused({ reason }: { reason: string }) {
  return (
    <Popover>
      <PopoverTrigger
        className={buttonVariants({ size: "sm", variant: "ghost" })}
      >
        Record
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-3">
        <PopoverHeader>
          <PopoverTitle>Recording isn't available here</PopoverTitle>
          <PopoverDescription>{reason}</PopoverDescription>
        </PopoverHeader>
      </PopoverContent>
    </Popover>
  );
}
