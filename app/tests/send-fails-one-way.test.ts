import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

// It reads every file under the app's source: past bun's 5 s on a loaded machine.
setDefaultTimeout(15_000);

/**
 * EVERY SEND OF A PERSON'S MESSAGE SAYS ITS FAILURE ONE WAY.
 *
 * FOUND ON STAGING E2E (build 317): a group's send that failed said "Couldn't reach OpenBot..." as red
 * text over the box, with no notice and no Try again, while a conversation with one Bot said it as the
 * app's notice with Try again. The group's screen drew its send's error itself, beside the one place
 * that says it (lib/channels/unsent.ts), and send-never-silent.test.ts only looked for a failure
 * dropped, not for one said another way.
 *
 * So this holds every file that sends a message to the server, or starts a conversation with one, to
 * that one place: it says the failure through `unsentSaid`, `settleUnsent` or `useUnsentNotice`
 * (lib/channels/unsent.ts, components/channels/unsent-notice.tsx), or settles it by the message's id
 * and throws it on (`failedStart`, lib/channels/start.ts) to a screen that does. And no screen draws a
 * send's error as text of its own (`send.error`).
 *
 * The behaviour, through the real screen, is group-send-fails-out-loud.test.tsx; in a browser, the
 * group case of send-fails-every-transport-browser.test.tsx.
 */
const ROOT = join(import.meta.dir, "..", "src");

/**
 * The calls that send a person's message, or start a conversation with it: a group's or shared
 * conversation's message (`sendGroupMessageMutationOptions`, the one caller of the API's
 * `sendConversationMessage`), the main chat's tagged send, and the starts that send a first message.
 * Their definitions don't count.
 */
const SENDS =
  /(?<!function\s)\b(?:sendGroupMessageMutationOptions|useMainChatSend|startGroupWith|startGroup|startShared|sendNewSubthread|sendConversationMessage)\s*\(/;
/** The one place a send's failure is said, or settled and thrown on to it. */
const SAYS =
  /\b(?:unsentSaid|settleUnsent|useUnsentNotice|failedStart|sayUnsaid)\b/;
/** A send's error drawn by the screen itself. */
const DRAWS_ITS_OWN = /\bsend\s*\.\s*error\b/;

/**
 * Files that send and say nothing of it, each for its reason. This list only shrinks.
 */
const SAID_ELSEWHERE: Readonly<Record<string, string>> = {
  // The generated API client: its callers say it.
  "lib/api/generated/conversations/conversations.ts":
    "the generated client; lib/groups.ts is its one caller",
  // The send itself: it throws to its callers, each held to this rule.
  "lib/groups.ts": "the send's own definition; it throws to its callers",
  // The way on from a refusal: its failure says so in a toast, and its button stays to press again.
  "components/channels/start-elsewhere-button.tsx":
    "a refusal's way on; the words stay in the box and the button stays to press again",
};

function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)
      ? [path]
      : [];
  });
}

/** The ways `source` goes around the one place a send's failure is said. */
function around(source: string): string[] {
  // A comment's or a task's own send is not a message to a Bot: only files that send one count.
  if (!SENDS.test(source)) return [];
  const found: string[] = [];
  if (!SAYS.test(source)) found.push("sends, says not");
  if (DRAWS_ITS_OWN.test(source)) found.push("draws send.error");
  return found;
}

test("every file that sends a person's message says its failure through the one place", () => {
  const astray: string[] = [];
  for (const file of files(ROOT)) {
    const name = relative(ROOT, file);
    if (SAID_ELSEWHERE[name]) continue;
    for (const way of around(readFileSync(file, "utf8")))
      astray.push(`${name}: ${way}`);
  }
  expect(astray).toEqual([]);
});

test("every file excused still sends, so the list only shrinks", () => {
  const sendsNoLonger = Object.keys(SAID_ELSEWHERE).filter(
    (name) => !SENDS.test(readFileSync(join(ROOT, name), "utf8")),
  );
  expect(sendsNoLonger).toEqual([]);
});

test("the rule finds a send said another way, and lets one said the one way through", () => {
  // What group-chat.tsx had before: its own red text under the box.
  expect(
    around(
      'const send = useMutation(sendGroupMessageMutationOptions(queryClient, id));\n{send.error ? <p role="alert">{failureSaid(send.error)}</p> : null}',
    ),
  ).toEqual(["sends, says not", "draws send.error"]);
  // What New Subthread had before: the tagged send's failure in words of its own.
  expect(
    around(
      'const sendTagged = useMainChatSend();\ntry { await sendTagged(x) } catch (caught) { setError(failureOf(caught, "Couldn\'t start the subthread.")) }',
    ),
  ).toEqual(["sends, says not"]);
  // Said the one way.
  expect(
    around(
      "const send = useMutation(sendGroupMessageMutationOptions(queryClient, id));\nconst said = await settleUnsent(error, held);",
    ),
  ).toEqual([]);
  // A definition sends nothing.
  expect(
    around("export function sendGroupMessageMutationOptions(queryClient) {}"),
  ).toEqual([]);
});
