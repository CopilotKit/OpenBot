/**
 * Writes the phone's copies of what it reads from shared/.
 *
 * OpenBot Mobile is a package of its own and doesn't import shared/ (mobile/AGENTS.md), so what it needs from
 * there is written into mobile/src/shared-copy/ by this script and committed, as the color scheme's copies are
 * (tokens/generate.ts). Never edit a copy: change shared/ and run `bun run mobile:shared`.
 * mobile/tests/tool-name-copy.test.ts fails when a copy no longer says what shared/ says.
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
 *   phone keeps another, so the phone never shows a second clock beside the web app's.
 */
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const out = join(root, "mobile", "src", "shared-copy");
const entry = join(out, ".entry.ts");

const HEADER = `/**
 * Written by scripts/generate-mobile-shared.ts from shared/tool-name.ts, shared/app-name.ts, shared/event-name.ts, shared/research.ts, shared/connect-prompt.ts, shared/live-check-in.ts, shared/chief-of-staff-schedule.ts, shared/proactivity-look-words.ts, shared/person-time-zone.ts and shared/scheduled-time.ts. Do not edit: change shared/ and run
 * \`bun run mobile:shared\`.
 */
`;

await mkdir(out, { recursive: true });
await writeFile(
  entry,
  [
    'export { researchRoleOfToolName } from "../../../shared/research";',
    'export { readToolName } from "../../../shared/tool-name";',
    'export { appName } from "../../../shared/app-name";',
    'export { eventName, eventWords } from "../../../shared/event-name";',
    'export { readAnotherAccountPrompt, readConnectPrompt, SHOW_APP_ACCESS_TOOL } from "../../../shared/connect-prompt";',
    'export { readLiveCheckIn } from "../../../shared/live-check-in";',
    'export { CHIEF_OF_STAFF_DEFAULT, CHIEF_OF_STAFF_DEFAULT_WORDS, CHIEF_OF_STAFF_SCHEDULES, CHIEF_OF_STAFF_WHAT_IT_IS, scheduleChoiceLabel } from "../../../shared/chief-of-staff-schedule";',
    'export { lookSentences, lookWakeSentence } from "../../../shared/proactivity-look-words";',
    'export { deviceTimeZone, deviceZoneDiffers, zoneName } from "../../../shared/person-time-zone";',
    'export { sayClock, sayDay, sayMoment, sayNext, sayScheduleIn, sayTimeOfDay, scheduleZoneNamed } from "../../../shared/scheduled-time";',
    "",
  ].join("\n"),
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
    process.exit(1);
  }
  const code = await built.outputs[0]?.text();
  if (!code) throw new Error("Nothing was built.");
  // The bundler names each source by its path on this computer in a comment: left out, so the copy is the same
  // wherever it is written.
  const clean = code
    .split("\n")
    .filter((line) => !/^\/\/ .*\.ts$/.test(line))
    .join("\n");
  await writeFile(join(out, "tool-name.js"), `${HEADER}${clean}`);
} finally {
  await rm(entry, { force: true });
}
console.log("Wrote mobile/src/shared-copy/tool-name.js");
