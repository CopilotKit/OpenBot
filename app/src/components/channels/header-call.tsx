import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { ChatIcon } from "@/components/icons";
import { WorkButton } from "@/components/licence/work-button";
import { finishAttributes } from "@/lib/finish";
import { failureSaid, HeldNotice, isHeld } from "@/lib/load-failure";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import type { VoiceSession } from "@/lib/voice/session";
import { type CallSlot, type HeaderCall, useCallSlot } from "./voice-call-slot";

/**
 * CALL, IN A CONVERSATION'S HEAD (the new design's `#startCall` and `#voicePanel`). Call starts a
 * voice call with the Bot; while it is on, the call's own controls stand in its place: what the call
 * is doing, how long it has run, **Show captions**, **Mute** and **End**. Nothing covers the
 * conversation, so it reads on while the call runs.
 *
 * Call waits while dictation is on in the message box ("Finish dictation to call"), as the message
 * box's microphone waits during a call ("End the call to dictate a message").
 */
export function HeaderCallButton({ slot }: { slot: CallSlot }) {
  const { call, dictating } = useCallSlot(slot);
  if (!call) return null;
  return <CallStart call={call} dictating={dictating} />;
}

/** The live call's controls, in Call's place while it is on. */
export function HeaderCallPanel({ slot }: { slot: CallSlot }) {
  const { call } = useCallSlot(slot);
  if (!call) return null;
  return <CallPanel call={call} />;
}

function useCallState(session: VoiceSession) {
  return useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot,
  );
}

function CallStart({
  call,
  dictating,
}: {
  call: HeaderCall;
  dictating: boolean;
}) {
  const state = useCallState(call.session);
  if (state.phase !== "idle") return null;
  const title = !call.supported
    ? "Voice calls need a microphone and a secure (HTTPS) connection"
    : dictating
      ? "Finish dictation to call"
      : `Call ${call.name}`;
  return (
    <button
      // Its name where a phone draws the handset alone, as it does on a computer.
      aria-label="Call"
      className="head-call"
      disabled={dictating || !call.supported}
      onClick={call.open}
      title={title}
      type="button"
    >
      <ChatIcon.call aria-hidden />
      <span>Call</span>
    </button>
  );
}

function clock(seconds: number): string {
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

function CallPanel({ call }: { call: HeaderCall }) {
  const state = useCallState(call.session);
  const [captions, setCaptions] = useState(false);
  const captionsButton = useRef<HTMLButtonElement>(null);
  const detailId = useId();
  const on = state.phase !== "idle";
  // Opening the call puts the keys on its controls, as the design does; a new call starts with
  // captions closed.
  useEffect(() => {
    if (!on) return;
    setCaptions(false);
    captionsButton.current?.focus({ preventScroll: true });
  }, [on]);
  // Escape closes the captions first.
  useEffect(() => {
    if (!captions) return;
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setCaptions(false);
      captionsButton.current?.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", close, true);
    return () => window.removeEventListener("keydown", close, true);
  }, [captions]);
  if (!on) return null;
  const connecting = state.phase === "connecting";
  const failed = state.phase === "error";
  // OpenBot holding off (busy): said calmly, with its own Try again, never as a failed call.
  const held = failed && isHeld(state.error);
  const callAgain = () => {
    // Bots can't run until a card is added: the dialog says why, in place of a call.
    if (stopIfNeedsCard()) return;
    void call.session.start();
  };
  const status = held
    ? "Try again in a moment"
    : failed
      ? "Call unavailable"
      : connecting
        ? "Connecting…"
        : state.speaking
          ? `${call.name} is speaking`
          : call.taskRunning
            ? "Working on your request"
            : state.muted
              ? "Your microphone is muted"
              : state.listening
                ? "Listening to you"
                : "Ready when you are";
  const words = failed
    ? null
    : state.reply ||
      state.transcript ||
      "Speak when you’re ready. This call is part of this conversation.";
  return (
    <section
      aria-label={`Voice call with ${call.name}`}
      className="head-call-panel"
      {...(call.seed ? finishAttributes(call.seed, call.finish) : {})}
    >
      <div className="head-call-bar">
        <span className="head-call-shape" data-speaking={state.speaking}>
          <AbstractAvatar
            finish={call.finish}
            name={call.name}
            seed={call.seed}
            size={21}
          />
        </span>
        <span className="head-call-line" role="status" title={status}>
          {status}
        </span>
        <span
          aria-label="Call duration"
          className="head-call-clock"
          role="timer"
        >
          {clock(state.seconds)}
        </span>
        <span aria-hidden className="head-call-rule" />
        <button
          aria-controls={detailId}
          aria-expanded={captions}
          aria-label={captions ? "Hide captions" : "Show captions"}
          className="head-call-control"
          onClick={() => setCaptions((open) => !open)}
          ref={captionsButton}
          title={captions ? "Hide captions" : "Show captions"}
          type="button"
        >
          <ChatIcon.captions aria-hidden />
        </button>
        <button
          aria-label={state.muted ? "Unmute" : "Mute"}
          aria-pressed={state.muted}
          className="head-call-control"
          disabled={connecting || failed}
          onClick={call.session.mute}
          title={
            state.muted
              ? "Unmute your microphone"
              : "Mute your microphone · you’ll still hear the Bot"
          }
          type="button"
        >
          {state.muted ? (
            <ChatIcon.micOff aria-hidden />
          ) : (
            <ChatIcon.mic aria-hidden />
          )}
        </button>
        <button
          aria-label="End voice call"
          className="head-call-control head-call-end"
          onClick={call.session.end}
          title="End call"
          type="button"
        >
          <ChatIcon.call aria-hidden />
        </button>
      </div>
      {captions || failed ? (
        <div className="head-call-detail" id={detailId}>
          <div className="head-call-caption-head">
            <strong>{call.name}</strong>
          </div>
          {held ? (
            <HeldNotice
              className="items-start text-left"
              error={state.error}
              onTryAgain={callAgain}
            />
          ) : failed ? (
            <>
              <p className="head-call-failed" role="alert">
                {failureSaid(state.error)}
              </p>
              <WorkButton
                className="mt-2"
                onClick={callAgain}
                size="sm"
                variant="ghost"
              >
                Try again
              </WorkButton>
            </>
          ) : (
            <p aria-live="polite" className="head-call-words">
              {words}
            </p>
          )}
        </div>
      ) : null}
    </section>
  );
}
