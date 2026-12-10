import type { SaveVoiceSessionInput } from "@openbot/shared/voice-session";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { VoiceSession } from "@/lib/voice/session";
import { connectWebRtc } from "@/lib/voice/webrtc";

setCurrentOrganization("default");

/**
 * The app's own voice call, in the page: the real session over the real WebRTC transport, as the
 * call card starts it (use-voice-call.ts), with the calls it saves kept where the test can read
 * them. The provider at the other end is the test's.
 */
const saved: SaveVoiceSessionInput[] = [];
const session = new VoiceSession({
  channelId: "conversation-1",
  connect: connectWebRtc,
  askAgent: async () => "Done",
  context: () => "user: Plan the Lisbon trip",
  onEnd: (call) => saved.push(call),
});

Object.assign(window, {
  voice: {
    start: () => session.start(),
    end: () => session.end(),
    state: () => {
      const { phase, seconds, error, muted } = session.getSnapshot();
      return { phase, seconds, error: error?.message, muted };
    },
    saved: () => saved,
  },
});
document.body.dataset.ready = "true";
