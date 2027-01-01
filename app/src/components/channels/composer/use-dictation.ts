import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import {
  dictationLanguages,
  LiveDictation,
  liveDictationSource,
} from "@/lib/dictation/live";
import {
  recordingSupported,
  startRecording,
  transcribeRecording,
} from "@/lib/dictation/recording";
import {
  type DictationIntent,
  DictationSession,
} from "@/lib/dictation/session";
import { queryClient } from "@/query-client";

/**
 * How this composer dictates:
 * - `recording`: OpenBot has a transcription provider. The composer records, then the server
 *   transcribes. This wins whenever a provider is configured.
 * - `live`: no provider, but this computer or browser recognises speech. Words stream into the box.
 * - null: neither, and there is no microphone button.
 */
export type DictationMode = "recording" | "live" | null;

export function useDictation(
  handlers: {
    onTranscript: (text: string, intent: DictationIntent) => void;
    onLiveStart: () => void;
    onLiveText: (text: string) => void;
  },
  disabled: boolean,
  /**
   * The new design's box (under the `redesign` switch): live dictation takes the box's place with the
   * same line a recording does (Cancel, the time, the words, Stop and transcribe, Transcribe and send),
   * and says a problem inside it, so it counts as `busy` too. Today's box keeps the words in the box.
   */
  liveInLine = false,
) {
  const { data, isError } = useQuery(
    { ...deploymentCapabilitiesQueryOptions(), enabled: !disabled },
    queryClient,
  );
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const [session] = useState(
    () =>
      new DictationSession({
        record: startRecording,
        transcribe: transcribeRecording,
        onTranscript: (text, intent) =>
          handlersRef.current.onTranscript(text, intent),
      }),
  );
  const [source] = useState(() => liveDictationSource());
  const [live] = useState(
    () =>
      new LiveDictation({
        source: () => source,
        languages: () =>
          typeof navigator === "undefined"
            ? dictationLanguages(undefined)
            : dictationLanguages(navigator.language, navigator.languages ?? []),
        onStart: () => handlersRef.current.onLiveStart(),
        onText: (text) => handlersRef.current.onLiveText(text),
      }),
  );
  const state = useSyncExternalStore(
    session.subscribe,
    session.getSnapshot,
    session.getSnapshot,
  );
  const liveState = useSyncExternalStore(
    live.subscribe,
    live.getSnapshot,
    live.getSnapshot,
  );
  const mode: DictationMode =
    data?.transcription === true
      ? "recording"
      : (data || isError) && source
        ? "live"
        : null;
  useEffect(() => {
    if (disabled || mode !== "recording") session.cancel();
    if (disabled || mode !== "live") live.release();
    return () => {
      session.cancel();
      live.release();
    };
  }, [disabled, mode, session, live]);
  const liveActive =
    liveState.phase === "preparing" ||
    liveState.phase === "listening" ||
    liveState.phase === "stopping";
  return {
    mode,
    session,
    state,
    available: mode !== null,
    supported: mode === "live" || recordingSupported(),
    /**
     * A recording is under way and has the composer's place: the box is hidden. In the new design's
     * box, so is live dictation, and its problem, until Cancel lets it go.
     */
    busy:
      state.phase !== "idle" ||
      (liveInLine &&
        mode === "live" &&
        (liveActive || liveState.phase === "error")),
    /** Live dictation draws the recording's line in the box's place (the new design). */
    liveInLine,
    live: {
      session: live,
      state: liveState,
      /** Listening, about to, or finishing: Enter stops it, and nothing sends. */
      active: liveActive,
    },
  };
}
