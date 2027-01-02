import { getVoiceConfiguration } from "@/lib/api/generated/voice/voice";
import { organizationId } from "@/lib/api/request";
import { ClientError, NoAnswerError } from "@/lib/client";
import type { ConnectVoice } from "./types";
import { connectWebRtc } from "./webrtc";
import { connectWebSocket } from "./websocket";

/** What a person reads when the voice configuration can't be read and the server said nothing. */
const VOICE_UNAVAILABLE =
  "Voice calls are unavailable. Check OpenBot's voice configuration.";

export function voiceSupported(): boolean {
  return (
    typeof navigator !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia)
  );
}

export const connectVoice: ConnectVoice = async (options) => {
  if (!voiceSupported())
    throw new Error(
      "Voice calls need a supported browser and HTTPS or localhost.",
    );
  const config: unknown = await getVoiceConfiguration(organizationId(), {
    signal: options.signal,
    fallback: VOICE_UNAVAILABLE,
  }).catch((error: unknown) => {
    // A call that was hung up while this was asked is not a fault to report.
    if (error instanceof DOMException && error.name === "AbortError")
      throw error;
    /*
     * The server's answer, kept whole: its own sentence is what the call says, and a refusal that
     * asking again can change (a 429, an outage, no answer at all) is waited out and asked again
     * by the call (session.ts). Replaced by one fixed sentence, a 429 ended the call as if voice
     * were switched off.
     */
    if (error instanceof ClientError || error instanceof NoAnswerError)
      throw error;
    throw new Error(VOICE_UNAVAILABLE);
  });
  if (config && typeof config === "object" && "transport" in config) {
    if (config.transport === "webrtc") return connectWebRtc(options);
    if (config.transport === "websocket") return connectWebSocket(options);
  }
  throw new Error("OpenBot uses a voice connection this app doesn't support.");
};
