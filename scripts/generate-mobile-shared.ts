/**
 * Writes the phone's copies of what it reads from shared/.
 *
 * OpenBot Mobile is a package of its own and doesn't import shared/ (mobile/AGENTS.md), so what it needs from
 * there is written into mobile/src/shared-copy/ by this script and committed, as the color scheme's copies are
 * (tokens/generate.ts). Never edit a copy: change shared/ and run `bun run mobile:shared`.
 * mobile/tests/tool-name-copy.test.ts and mobile/tests/ai-providers-copy.test.ts fail when a copy isn't, byte for
 * byte, what this script would write now, and `bun run mobile:shared:check` (mobile/tests/shared-copy-fresh.test.ts in
 * CI) fails on any file in the folder that isn't, including one that nothing writes.
 *
 * - tool-name.js: `readToolName`, a tool call's name in words ("Asking you", "Asked you"),
 *   `researchRoleOfToolName`, whether a call searches the web or reads pages, and `readConnectPrompt` and
 *   `readAnotherAccountPrompt`, the app a Bot couldn't use that its step names (shared/connect-prompt.ts), with
 *   everything they read from shared/ bundled in, so a step a Bot takes reads on the phone as it does in the web
 *   app, and an app it couldn't use is drawn as the same card; and `readLiveCheckIn` (shared/live-check-in.ts), the
 *   turn a check-in the person watches starts with, so it is drawn as that check-in rather than as their message;
 *   and the Chief of Staff's default timing and its schedules (shared/chief-of-staff-schedule.ts), so the phone
 *   names the same default as the web app, the docs and the server; and `appName` and `eventName`
 *   (shared/app-name.ts, shared/event-name.ts), the one way an app and an event are named, so the phone never
 *   keeps a naming rule of its own (it read "Github" where the web said "GitHub"); and a look's sentences
 *   (shared/proactivity-look-words.ts), so Recent looks reads on the phone as Activity does on the web; and the one
 *   way a scheduled time is said (shared/scheduled-time.ts), on the person's kept clock with its zone named when the
 *   phone keeps another, so the phone never shows a second clock beside the web app's; and `withoutOpenBotNotes`
 *   (shared/openbot-notes.ts), a tool's result without the notes OpenBot wrote onto it for the model, so a step that
 *   worked never reads as one that didn't; and `supersededAcknowledgements` (shared/orchestration.ts), so a job's
 *   acknowledgement and its outcome are one message on the phone as on the web; and `latestSteers`, `readTaskReport`
 *   and `TOLD_IT` (shared/orchestration.ts), so what the person told a job in its thread reads "You told it" where
 *   they said it, once per job, never as the Bot's words; and `botLookingState` and `botLookingBadge` (shared/bot-looking.ts),
 *   the one rule for whether a Bot looks, so a Bot's row on the phone never says it looks where its tab says it
 *   doesn't; and `lookWaitsOnYou`, `lookRunning` and `activityLookRun` (shared/paused-look.ts), the one rule for
 *   whether a look is paused waiting on the person or still under way, so no screen reads a paused look as looking;
 *   and `desktopStepEnding` (shared/desktop-step.ts) with `ownToolAttempt` and `ownToolFailedLabel`, so a step on a
 *   Windows computer that didn't happen reads "Didn't open program" on the phone as on the web, never "Opened program";
 *   and `settingsAsk` and `routinesAsk`, what an approval of a settings tool or a Routines screen's tool asks to do,
 *   so the phone's approval card says "add someone to a shared conversation" as the web's does. The phone kept its
 *   own list of these, which had no words for a tool added after it was written; and `approvalPhrase`, what every
 *   approval asks to do, and `shareWords`, what a request to share something private says under it, so the phone's
 *   card title and body are the web's. The phone named the rest from a copy of its own, which read a share to
 *   another person's Bot as "share private information on handoff:1Mt7…" over "Audience", "Recipients" and
 *   "Preview" (dogfooding, 18 Dec 2026); and `TIME_ZONE_HEADER` (shared/person-time-zone.ts) and `CAPABILITIES_HEADER`
 *   (shared/client-capabilities.ts), the headers every request names the phone's zone and what it understands in, so
 *   the phone names them as the server reads them, never from a copy of its own.
 * - ai-providers.ts and ai-provider-brands.ts: shared/ai-providers.ts and shared/ai-provider-brands.ts, word for
 *   word under a header. Both import nothing, so they are copied rather than bundled, and the phone lists the
 *   same rows first, presets, AWS Regions, names and marks as the web app and OpenBot Desktop.
 * - affirmation-words.ts: shared/affirmation-words.ts, word for word: the one list of what only agrees ("yes",
 *   "ok", "go ahead"), which the server holds a send by while a request waits on the person, so no app keeps a
 *   second list of its own.
 * - app-asks.ts: shared/app-asks.ts, word for word, so the phone's directory marks an app Requested exactly where the
 *   web app's does: the person's request still waits on an admin to turn it on, for no Bot in particular.
 * - app-note.ts: shared/app-note.ts, word for word, so a message OpenBot made for a Bot's model is never drawn
 *   on the phone as the person's own, as the web app never draws it.
 * - person-answer.ts: shared/person-answer.ts, word for word, so a person's answer to a Bot's question shows on the
 *   phone as in the web app: only their words, never the question it quotes or the line naming a file, which are
 *   for the Bot. The phone drew the quoted question on every answer (1 Jan 2027).
 * - approval-choices.ts: shared/approval-choices.ts, word for word, so an approval's answers on the phone name
 *   how far each reaches in the web app's words ("Always allow for this Bot").
 * - approval-outcomes.ts: shared/approval-outcomes.ts, word for word, so a step the person declined, or one
 *   skipped for nobody to approve, reads on the phone as it does in the web app. The phone kept its own copy of
 *   one sentence, which went stale the day the sentence changed. It imports bot-prompt/unsent.ts, copied beside
 *   it in its folder: a copy's own imports are copies too, or the phone doesn't build (mobile/tests/
 *   ai-providers-copy.test.ts fails a copy that imports a file that isn't copied).
 * - approval-settings-words.ts: shared/approval-settings-words.ts, word for word, so Skip approvals means and still
 *   asks about the same things on the phone as it does in the web app.
 * - assistant-import.ts: shared/assistant-import.ts, word for word, so an import from another assistant is still
 *   going, asked about again on the same pace, and carried on from the same parts on the phone as in the web app. Each
 *   app kept its own copy of these rules, which nothing held to the other's.
 * - approval-rule-words.ts: shared/approval-rule-words.ts, word for word, so what an approval rule does ("Ask before
 *   taking action") reads on the phone's rules screen as on the web app's. Each app kept its own copy of the list.
 * - bot-list-words.ts: shared/bot-list-words.ts, word for word, so the Bots list's folded Hidden section and its
 *   Show button read on the phone as on the web app's phone Bots list.
 * - bot-templates.ts and bot-templates/*.ts: shared/bot-templates.ts and its folder, word for word, so New Bot's
 *   Templates on the phone offer the web app's templates, with their instructions, colour and skills.
 * - template-skills.ts: shared/template-skills.ts, word for word, so a template's skills land on a Bot made on the
 *   phone where they land on one made on the web, never over another skill.
 * - bot-text.ts: shared/bot-text.ts, word for word, so a Bot's name, title, what it does and instructions are held
 *   on the phone to the server's limits, counted as the server counts them, in the web app's words. The phone kept
 *   its own limits, which held What it does to 1000 characters after the web and the server took 5000.
 * - company-sign-in-words.ts: shared/company-sign-in-words.ts, word for word, so the buttons that link a company
 *   account read on the phone as in the web app ("Link your company account", "Link through acme.com"). Each app kept
 *   its own copy of these words.
 * - conversation-actions.ts: shared/conversation-actions.ts, word for word, so a subthread's Rename, Move to… and
 *   Delete on the phone ask what the web app's dialogs ask, and Move to… is offered where the web app offers it.
 * - conversation-names.ts: shared/conversation-names.ts, word for word, so the words for someone the server can't
 *   name ("Deleted user", "Someone who left", "A Bot no longer here") and who a line is from read on the phone as
 *   they do in the web app. The phone kept its own copies, and said "Someone who left" for everyone who had left. Also
 *   `peopleNamed`, the name each person the lines name is said by, which the phone had trimmed where the web doesn't.
 * - conversation-state.ts: shared/conversation-state.ts, word for word, so a conversation's state on its row
 *   (Working, Needs input, Approval, Done, Idle), which the server decides, reads on the phone as on the web.
 * - dock-order.ts: shared/dock-order.ts, word for word, so the decision dock on the phone shows the requests waiting,
 *   and in the order, the web app's dock does, and keeps what the person picked as it does. The phone kept a hand
 *   copy, which fell behind each time the web's rule changed: it had neither the person's pick nor the order a
 *   reopened chat remembers (2 Jan 2027).
 * - feature-gates.ts: shared/feature-gates.ts, word for word, so a feature this OpenBot doesn't have set up
 *   reads on the phone as it does in the web app ("Slack isn't available on this OpenBot yet."), never sending
 *   anybody to an admin who can't turn it on. The phone kept its own sentence, which did.
 * - hand-back-words.ts: shared/hand-back-words.ts, word for word, so Hand back names the Bot and the work, and says
 *   what stays as it is, on the phone as on the web. Each app kept its own copy, and both named the Bot alone.
 * - held-for.ts: shared/held-for.ts, word for word, so a send the server held for a request it waits on is read as
 *   held on the phone exactly when the web app reads it so. Each app kept its own copy of the rule.
 * - job-end.ts: shared/job-end.ts, word for word, so a subthread's job is read on the phone by the web app's rule:
 *   whether it is under way (its Bot drives, with Stop), how it ended, whether that end still stands (the person
 *   writing there again clears it), and where each line it ended on sits in the history. The phone never read the
 *   job, so an ended one kept its Bot driving with no line saying how it ended. It also says where a job stands
 *   (`jobStanding`, held by the person who took it over above all) on the phone's Inbox and Activity as on every
 *   web surface. Each read its status, and a held job said Working there while its thread said the person had it.
 * - job-end-words.ts: shared/job-end-words.ts, word for word, so how a job ended (Done, Stopped, Couldn't finish),
 *   and that the person took it over, reads on the phone as in the web app, on its row and in its subthread.
 * - inbox-words.ts and old-design-words.ts: shared/inbox-words.ts and shared/old-design-words.ts, word for word, so
 *   the phone says where something stands, and whose schedule a Bot looks on and where it reports, in the web app's
 *   words in either design: For review and "On your checks across Bots' schedule" in the new one, Needs you and "On
 *   your Chief of Staff's schedule" in the old. The phone kept its own copies of these lines, which said the Chief of
 *   Staff in the new design too. inbox-words.ts imports only old-design-words.ts, copied beside it.
 * - membership-words.ts: shared/membership-words.ts, word for word, so a shared conversation's membership lines
 *   ("You added Grace and Lin", "Lin left", "Ada made Grace the owner", "Ada took over this conversation") read on
 *   the phone as they do in the web app.
 *   Each app kept its own copy of these words, and the two drifted.
 * - message-box-words.ts: shared/message-box-words.ts, word for word, so an empty message box reads on the phone
 *   as in the web app in the new design ("Message…", "Message {Bot}…", "Message the group…"), and a screen reader
 *   calls it the same words without the ellipsis. The phone kept its own, which left the ellipsis off.
 * - new-bot.ts: shared/new-bot.ts, word for word, so a Bot made on the phone is made as one made on the web: the
 *   subtitle "Powered by OpenBot", OpenBot's own engine, the default instructions when none are written, and the
 *   Name field's words. The phone's New Bot copied What it does into the subtitle and sent its Instructions where the
 *   server keeps them only for the starter Bot.
 * - new-conversation-words.ts: shared/new-conversation-words.ts, word for word, so New chat's note on a shared
 *   conversation and its started-from line read on the phone as in the web app. The phone kept its own copy of the
 *   note, which went stale the day the web's changed.
 * - next-step.ts: shared/next-step.ts, word for word, so the item a Bot's `suggest_next_step` call opened, and what
 *   the item asks of the person, are read from its answer on the phone as in the web app. It imports only
 *   openbot-notes.ts, copied beside it.
 * - live-join.ts: shared/live-join.ts, word for word, so the phone reads a conversation's run status before asking
 *   for a join token, and joins only once a Bot's run has begun, as the web app does. Both asked too early, and the
 *   server refused with 409 (staging, 1 Jan 2027).
 * - open-requests-read.ts: shared/open-requests-read.ts, word for word, so the phone reads the person's open requests
 *   as the web app does: a later page that fails keeps what was read, with what was known, and says some may be
 *   missing. Both dropped every page read when a later one failed.
 * - openbot-notes.ts: shared/openbot-notes.ts, word for word, for next-step.ts to import beside it.
 * - outside-steps.ts: shared/outside-steps.ts, word for word, so a step in another product's screens (turning
 *   on ChatGPT's device code sign-in) reads on the phone as it does in the web app, held to the same docs.
 * - participants.ts: shared/participants.ts, word for word, so a subthread's Participants on the phone lists the Bots
 *   the web app's panel lists, each row saying and doing what it does there (Mention in this subthread, Open chat),
 *   with Mention a Bot or Take over after the list. It imports only mention-words.ts, copied beside it.
 * - people-actions.ts: shared/people-actions.ts, word for word, so a shared conversation's People sheet offers
 *   Leave, Remove and Make owner on the same rows as the web app's people panel, only where the server would do it.
 *   The web app offered Make owner to somebody who only reads, which the phone hid (31 Dec 2026). Leave's sentence too,
 *   which the phone said without the web's quotes.
 * - plan-meter-words.ts: shared/plan-meter-words.ts, word for word, so the phone's plan chip on Home counts the free
 *   trial in the web app's words ("212 of 500 Bot runs used", "42% used"), from what the server sent.
 * - plan-trial.ts: shared/plan-trial.ts, word for word, so the phone's plan chip says the trial is ending, or ended,
 *   exactly when the web app's message box and Plan row do. The phone kept its own copy of the rule.
 * - proactivity-words.ts: shared/proactivity-words.ts, word for word, so Not useful's reasons, where a covered Bot's
 *   items go, what the Bots section says of new Bots and how an event that wakes a check is named read on the phone as
 *   in the web app. The phone kept its own words for each, which said "I already knew" where the web said "Already
 *   knew".
 * - run-paused.ts: shared/run-paused.ts, word for word, so the call a paused run ends on is named on the phone by the
 *   one declaration the server, the web app and every chat surface read, never a second spelling of its own.
 * - retry-wait.ts: shared/retry-wait.ts, word for word, so every retry and poll on the phone waits a
 *   random time drawn as the web app draws it (full, equal or poll jitter), never on a fixed beat.
 * - scroll-edges.ts: shared/scroll-edges.ts, word for word, so the phone's dock fades an edge with more beyond it
 *   exactly where the web app's box does. The phone kept its own copy of the rule.
 * - search-covers.ts: shared/search-covers.ts, word for word, so the phone's Subthreads and Bots searches cover what
 *   every search in the web app covers (a Bot by name, its main chat, every subthread) in the same groups. The
 *   phone's Subthreads search dropped a Bot's main chat, which a search on the phone had always found (1 Jan 2027).
 *   It imports only search-words.ts, copied beside it.
 * - conversation-title.ts: shared/conversation-title.ts, word for word, so a conversation a search on the phone finds
 *   is called what the web app's search calls it: a main chat "Chat with {Bot}", any other its name.
 * - search-words.ts: shared/search-words.ts, word for word, so the phone's Inbox search finds a row by its title by the
 *   rule the web app's search finds it by (trimmed, lower-cased, anywhere in the title), never a matcher of its own.
 * - shared-conversation-refusals.ts: shared/shared-conversation-refusals.ts, word for word, so a shared conversation's
 *   refusals say on the phone what they say in the web app, and read again what the web app reads again. The phone kept
 *   its own, which had no words for a read-only member or a full conversation and never read the people again.
 * - sign-in-wait.ts: shared/sign-in-wait.ts, word for word, so a sign-in to an AI provider that is waiting for
 *   the person outlasts a dropped connection on the phone as it does in the web app.
 * - skill-form.ts: shared/skill-form.ts, word for word, so a skill's form on the phone takes what the web app's takes
 *   and refuses the rest in the web app's words. The phone kept its own words, which said "Give the skill a name."
 * - title-once.ts: shared/title-once.ts, word for word, so the line under an approval's title on the phone leaves out
 *   a first sentence that says the title again, by the rule the web app's card, dock and Inbox use. The stop-all card
 *   said "Stop 2 jobs in this conversation" twice, once as its title and again as its body's first line (1 Jan 2027).
 * - transcript-head.ts: shared/transcript-head.ts, word for word, so what heads a conversation (a Bot's first view, its
 *   introduction, or nothing in a subthread a Bot started) is decided on the phone as in the web app. The web app drew
 *   the Bot's introduction above a subthread a Bot started (staging, 1 Jan 2027).
 * - unsent-words.ts: shared/unsent-words.ts, word for word, so a message that wasn't sent says the same on the phone
 *   as in the web app: the server's own sentence where it gave one, one sentence for nothing answering, and never a
 *   status. The phone's sends said the platform's "Network request failed" and "Request failed (503)." in their place.
 * - unread.ts: shared/unread.ts, word for word, so a conversation is unread on the phone exactly when it is
 *   in the web app and in the server's count: a Bot said the last thing after the person last read it. The
 *   phone kept a rule of its own that left out who spoke last.
 * - way-back.ts: shared/way-back.ts, word for word, so a conversation's Back on the phone goes where the web app's
 *   goes: its first Bot the reader can use, else where they came from, never a Bot they can't use. A member of a
 *   shared conversation whose Bots were all the owner's had no way back on the web, and the phone named the owner's Bot.
 * - web-address.ts: shared/web-address.ts, word for word, so a picture in a Bot's reply loads at once on the phone
 *   exactly when it does in the web app (it is the server's own), and every other one waits for a tap.
 * - ai-provider-marks.ts: the text of each mark shared/ai-provider-brands.ts gives a provider
 *   (shared/marks/<id>.svg), unchanged, for react-native-svg to draw.
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { PROVIDER_BRANDS } from "../shared/ai-provider-brands";

const root = join(import.meta.dir, "..");
const out = join(root, "mobile", "src", "shared-copy");

const TOOL_NAME_HEADER = `/**
 * Written by scripts/generate-mobile-shared.ts from shared/tool-name.ts, shared/app-name.ts, shared/event-name.ts, shared/research.ts, shared/connect-prompt.ts, shared/live-check-in.ts, shared/chief-of-staff-schedule.ts, shared/proactivity-look-words.ts, shared/person-time-zone.ts, shared/scheduled-time.ts, shared/openbot-notes.ts, shared/orchestration.ts, shared/time-text.ts, shared/bot-looking.ts, shared/paused-look.ts, shared/desktop-step.ts and shared/client-capabilities.ts. Do not edit: change shared/ and run
 * \`bun run mobile:shared\`.
 */
`;

/** The files copied word for word from shared/, by the name each has in both places. */
export const COPIED = [
  "account-places.ts",
  "affirmation-words.ts",
  "app-asks.ts",
  "app-note.ts",
  "person-answer.ts",
  "ai-providers.ts",
  "ai-provider-brands.ts",
  "approval-choices.ts",
  "approval-outcomes.ts",
  "approval-rule-words.ts",
  "approval-settings-words.ts",
  "assistant-import.ts",
  "bot-prompt/unsent.ts",
  "bot-link.ts",
  "bot-list-words.ts",
  "bot-templates.ts",
  "bot-templates/business-intelligence.ts",
  "bot-templates/deep-research.ts",
  "bot-templates/meeting-briefing.ts",
  "bot-templates/plan-my-day.ts",
  "bot-templates/status-update.ts",
  "bot-text.ts",
  "company-sign-in-words.ts",
  "conversation-actions.ts",
  "conversation-names.ts",
  "conversation-state.ts",
  "conversation-title.ts",
  "coordinator.ts",
  "dock-order.ts",
  "feature-gates.ts",
  "hand-back-words.ts",
  "held-for.ts",
  "home-recipient.ts",
  "job-end.ts",
  "job-end-words.ts",
  "inbox-words.ts",
  "live-join.ts",
  "membership-words.ts",
  "mention-words.ts",
  "mentionable.ts",
  "message-box-words.ts",
  "new-bot.ts",
  "new-conversation-words.ts",
  "next-step.ts",
  "old-design-words.ts",
  "open-requests-read.ts",
  "openbot-notes.ts",
  "outside-steps.ts",
  "participants.ts",
  "people-actions.ts",
  "plan-meter-words.ts",
  "plan-trial.ts",
  "proactivity-words.ts",
  "reply-model.ts",
  "retry-wait.ts",
  "run-paused.ts",
  "scroll-edges.ts",
  "search-covers.ts",
  "search-words.ts",
  "shared-conversation-refusals.ts",
  "sign-in-wait.ts",
  "skill-form.ts",
  "swap-press.ts",
  "template-skills.ts",
  "title-once.ts",
  "transcript-head.ts",
  "turn-stopped.ts",
  "unsent-words.ts",
  "unread.ts",
  "way-back.ts",
  "web-address.ts",
] as const;

/** A word-for-word copy of a file in shared/: the file under a header that says where it came from. */
export function copiedFile(file: string, source: string): string {
  return `/**
 * Written by scripts/generate-mobile-shared.ts from shared/${file}, word for word. Do not edit: change shared/
 * and run \`bun run mobile:shared\`.
 */
${source}`;
}

/** The phone's copy of the providers' marks: the text of every mark shared/ai-provider-brands.ts names. */
export async function marksFile(): Promise<string> {
  const lines: string[] = [];
  for (const brand of Object.values(PROVIDER_BRANDS)) {
    if (!brand.mark) continue;
    const svg = await readFile(
      join(root, "shared", "marks", `${brand.mark}.svg`),
      "utf8",
    );
    lines.push(
      `  ${JSON.stringify(brand.mark)}:\n    ${JSON.stringify(svg.trim())},`,
    );
  }
  return `/**
 * Written by scripts/generate-mobile-shared.ts from shared/marks/, for every provider shared/ai-provider-brands.ts
 * gives a mark. Do not edit: change shared/ and run \`bun run mobile:shared\`.
 */

/** Each provider's own mark by its id: the text of shared/marks/<id>.svg, unchanged. */
export const PROVIDER_MARKS: Readonly<Record<string, string>> = {
${lines.join("\n")}
};
`;
}

/**
 * The phone's tool-name.js, as this script writes it: everything it reads from shared/ bundled into one file. Built
 * from an entry in a folder of its own, so the copy's test can build it while another run writes the real one.
 * mobile/tests/tool-name-copy.test.ts holds the committed copy to it byte for byte (FOUND FUSING 1.5: a new tool's
 * approval words were added to shared/ and the copy was never written again, so the phone's card read "arrange my
 * bots on OpenBot settings" where the web's read "arrange your Bots").
 */
export async function toolNameFile(): Promise<string> {
  const folder = await mkdtemp(join(out, ".build-"));
  const entry = join(folder, "entry.ts");
  const from = (file: string) => relative(folder, join(root, "shared", file));
  await writeFile(
    entry,
    TOOL_NAME_ENTRY.map((line) =>
      line.replace(/"\.\.\/\.\.\/\.\.\/shared\/([^"]+)"/, (_, file) =>
        JSON.stringify(from(file)),
      ),
    ).join("\n"),
  );
  try {
    const built = await Bun.build({
      entrypoints: [entry],
      format: "esm",
      target: "browser",
      minify: false,
    });
    if (!built.success) {
      for (const log of built.logs) console.error(log);
      throw new Error("The phone's tool-name.js didn't build.");
    }
    const code = await built.outputs[0]?.text();
    if (!code) throw new Error("Nothing was built.");
    // The bundler names each source, ours and a package's, by its path from where it was run, in a comment: left
    // out, so the copy is the same wherever it is written from.
    const clean = code
      .split("\n")
      .filter((line) => !/^\/\/ \S*\/\S+\.[a-z]+$/.test(line))
      .join("\n");
    return `${TOOL_NAME_HEADER}${clean}`;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** What tool-name.js exports, each from its file in shared/. */
const TOOL_NAME_ENTRY = [
  'export { researchRoleOfToolName } from "../../../shared/research";',
  'export { approvalPhrase, knowShortenedToolNames, knowToolTitles, ownToolAttempt, ownToolFailedLabel, readToolName, routinesAsk, settingsAsk, shareWords } from "../../../shared/tool-name";',
  'export { desktopStepEnding } from "../../../shared/desktop-step";',
  'export { appName } from "../../../shared/app-name";',
  'export { eventName, eventWords } from "../../../shared/event-name";',
  'export { readAnotherAccountPrompt, readConnectPrompt, SHOW_APP_ACCESS_TOOL } from "../../../shared/connect-prompt";',
  'export { readLiveCheckIn } from "../../../shared/live-check-in";',
  'export { CHIEF_OF_STAFF_DEFAULT, CHIEF_OF_STAFF_DEFAULT_WORDS, CHIEF_OF_STAFF_SCHEDULES, CHIEF_OF_STAFF_WHAT_IT_IS, scheduleChoiceLabel } from "../../../shared/chief-of-staff-schedule";',
  'export { lookSentences, lookWakeSentence } from "../../../shared/proactivity-look-words";',
  'export { deviceTimeZone, deviceZoneDiffers, TIME_ZONE_HEADER, zoneName } from "../../../shared/person-time-zone";',
  'export { CAPABILITIES_HEADER } from "../../../shared/client-capabilities";',
  'export { sayClock, sayDay, sayMoment, sayNext, sayScheduleIn, sayTimeOfDay, scheduleZoneNamed } from "../../../shared/scheduled-time";',
  'export { withoutOpenBotNotes } from "../../../shared/openbot-notes";',
  'export { latestSteers, readTaskReport, supersededAcknowledgements, TOLD_IT } from "../../../shared/orchestration";',
  'export { formatDate, formatDateTime, formatTime, unbreakable } from "../../../shared/time-text";',
  'export { botLookingBadge, botLookingState } from "../../../shared/bot-looking";',
  'export { activityLookRun, lookRunning, lookWaitsOnYou } from "../../../shared/paused-look";',
  "",
];

/**
 * The files in mobile/src/shared-copy/ kept by hand, never written by this script, each with why. Everything else in
 * the folder is this script's.
 */
export const KEPT_BY_HAND: Readonly<Record<string, string>> = {
  "tool-name.d.ts":
    "the types of what tool-name.js exports, which a bundle doesn't carry",
};

/** Every file this script writes, by its path in mobile/src/shared-copy/, with what it holds. */
export async function generatedFiles(): Promise<Map<string, string>> {
  const files = new Map<string, string>();
  files.set("tool-name.js", await toolNameFile());
  for (const file of COPIED) {
    // A file in a folder of shared/ (the templates) keeps its folder, so its imports still reach.
    files.set(
      file,
      copiedFile(file, await readFile(join(root, "shared", file), "utf8")),
    );
  }
  files.set("ai-provider-marks.ts", await marksFile());
  return files;
}

/** Every file in mobile/src/shared-copy/ now, by its path there. */
export function committedFiles(): string[] {
  return [...new Bun.Glob("**/*").scanSync({ cwd: out })].sort();
}

/**
 * What differs between the copies as committed and as this script writes them now: a copy that isn't what shared/
 * says today, one never written, and a file nobody generates or keeps by hand. Empty when the copies are fresh.
 */
export async function staleCopies(): Promise<string[]> {
  const fresh = await generatedFiles();
  const problems: string[] = [];
  for (const [file, text] of fresh) {
    const path = join(out, file);
    if (!existsSync(path)) problems.push(`${file} is missing`);
    else if ((await readFile(path, "utf8")) !== text)
      problems.push(`${file} is out of date`);
  }
  for (const file of committedFiles()) {
    if (!fresh.has(file) && !(file in KEPT_BY_HAND)) {
      problems.push(
        `${file} is in the folder, but nothing writes it and it isn't kept by hand`,
      );
    }
  }
  return problems;
}

// Run as a script: `bun run mobile:shared` writes the copies; `bun run mobile:shared:check` writes nothing and fails
// when a committed copy isn't what this script would write now. Imported by the copy tests, it does neither.
if (import.meta.main) {
  if (process.argv.includes("--check")) {
    const problems = await staleCopies();
    if (problems.length > 0) {
      for (const problem of problems)
        console.error(`mobile/src/shared-copy/${problem}`);
      console.error(
        "The phone's copies of shared/ are stale: run `bun run mobile:shared` and commit the result.",
      );
      process.exit(1);
    }
    console.log(
      "The phone's copies of shared/ are what the generator writes now.",
    );
  } else {
    for (const [file, text] of await generatedFiles()) {
      await mkdir(dirname(join(out, file)), { recursive: true });
      await writeFile(join(out, file), text);
      console.log(`Wrote mobile/src/shared-copy/${file}`);
    }
  }
}
