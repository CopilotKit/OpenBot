/**
 * WHETHER A FRAME A TEST'S FAKE SERVER HEARD IS ONE OF THE INTELLIGENCE GATEWAY'S PHOENIX FRAMES:
 * `[joinRef, ref, topic, event, payload]`, a JSON array.
 *
 * The fake servers in these tests answer every socket the app opens with the gateway's Phoenix
 * protocol, the conversation events socket included, where the real server keeps the two apart.
 * Since the app says on that socket which conversations it has on screen (`conversationView` in
 * api/asyncapi.yaml, a JSON object), a fake that read every frame as a Phoenix array threw on it:
 * the memory soak (`live-turn-memory.test.tsx`) failed on "{} is not iterable" on 13 Dec 2026, and
 * every fake built the same way would have. The server reads `conversationView` on the conversation
 * events socket and ignores whatever else a client sends there, so a fake passes over any frame that
 * is not a Phoenix array, as that socket would. `phoenix-fakes-pass-other-frames.test.ts` holds every
 * fake here to it.
 */
export function isPhoenixFrame(message: string | Buffer): boolean {
  try {
    return Array.isArray(JSON.parse(String(message)));
  } catch {
    return false;
  }
}
