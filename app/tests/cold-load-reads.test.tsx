import { expect, test } from "bun:test";
import {
  BOT_ID,
  CHANNEL_ID,
  coldLoadScene,
  ORGANIZATION,
  SLOW_REPLAY_MS,
  THREAD,
} from "./cold-load-scene";
import { conversationPath } from "./conversations-api";

/*
 * A BOT'S CHAT OPENED COLD READS WHAT IT SHOWS FIRST ONCE.
 *
 * FOUND IN A COLD LOAD MEASURED IN CHROMIUM AND WEBKIT (1 Jan 2027): the conversation's messages were
 * read twice as a Bot's chat opened, the second read the whole newest page again a moment after the
 * first had drawn it. The join's replay of a long conversation is slower than its deadline, and a
 * join ended there read the store a second time rather than use the read taken with it.
 *
 * The app as it ships, opened cold at a Bot's chat (cold-load-scene.tsx), with a replay slower than
 * the join's deadline. Every read of what the screen shows first (the conversation, its Bot, its
 * newest messages) is counted, and each must be asked once.
 *
 * The conversation list's own socket is left closed here. When it first opens it reads the open
 * conversation again on purpose, for anything said between the first read and the socket opening
 * (`readLists`, use-channel-events.ts): a read for what the socket missed, not the screen's first,
 * counted with the whole load in cold-load-requests.test.tsx.
 */

const scene = coldLoadScene({ eventsSocket: false });

test("a Bot's chat opened cold reads its messages, the conversation and its Bot once each", async () => {
  await scene.openCold();
  // Past the replay's end, the join's deadline, and every read a news check would make after it.
  await scene.sleep(SLOW_REPLAY_MS + 3_000);
  scene.trace();

  const newestPage = scene.readsOf(
    new RegExp(`^/api/copilotkit/threads/${THREAD}/messages$`),
    (query) => !query.has("after") && !query.has("before"),
  );
  const conversation = scene.readsOf(
    new RegExp(`^${conversationPath(CHANNEL_ID)}$`),
    () => true,
  );
  const bot = scene.readsOf(
    new RegExp(`^${ORGANIZATION}/bots/${BOT_ID}$`),
    () => true,
  );
  expect({ newestPage, conversation, bot }).toEqual({
    newestPage: 1,
    conversation: 1,
    bot: 1,
  });
}, 30_000);
