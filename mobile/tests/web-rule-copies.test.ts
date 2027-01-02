/**
 * NO PHONE FILE KEEPS A HAND COPY OF A WEB RULE THAT NOTHING HOLDS TO THE WEB'S.
 *
 * OpenBot Mobile can't import the web app or shared/ (mobile/AGENTS.md), so a rule both apps follow reaches the phone
 * one of two ways:
 * - generated: the rule lives in shared/, and `bun run mobile:shared` (scripts/generate-mobile-shared.ts) writes the
 *   phone's copy into src/shared-copy/, which the copy tests hold byte for byte. This is the way to prefer;
 * - a hand copy with a parity test: a test here imports the phone's file and the web's (or shared/'s) and runs both on
 *   the same real cases, so the two can't drift apart without going red.
 *
 * A hand copy with neither drifts: the phone's dock order fell behind the web's on many scenarios, because the web's
 * rule changed and the phone's test only ran the phone's copy. So this fails any phone file that
 * - exports a function or value under the same name as one a web file or a shared/ file exports (a copy of its rule),
 *   unless a test here imports both files, or
 * - names a web file it follows (app/src/...), unless a test here imports it and the web app or shared/,
 * and isn't in ALLOWED below with the reason nothing needs to hold it.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { Glob } from "bun";

setDefaultTimeout(15_000);

const ROOT = resolve(import.meta.dir, "..", "..");
const PHONE = "mobile/src";
const TESTS = "mobile/tests";

/**
 * Names that two files share without one copying the other's rule: each too plain to mean a copy. A name goes here
 * only when it is a helper's or a setting's everyday name, never a rule's.
 */
const NOT_A_RULE: Readonly<Record<string, string>> = {
  clamp: "a number held between two others",
  cn: "joins class names",
  announce: "says a line to a screen reader",
  moved: "a word for a thing that moved, not the same rule",
  ME: "the path of the person's own record",
  CAPABILITIES: "what this client says it can do, each app its own list",
  firstLine: "the first line of some text",
  fileSize: "a file's size in words, each for its own screen",
  queryClient: "each app's own query cache",
  UNDO_MS: "how long an Undo stays, a setting each screen names",
  authClient: "each app's own sign-in client",
  apiRequest: "each app's own request helper",
  everyPage: "reads every page of a paged list",
  ORGANIZATION_HEADER: "the header's name, from the API description",
};

/**
 * A phone file's export that shares only its name with one web file's, or passes straight to the generated copy of the
 * same rule, as "phone file#name@web file", with what each one is. The phone's `isRunning` about an import is not the
 * web's `isRunning` about a routine. Only that one web file is let off: another that exports the name is still owed.
 */
const SAME_NAME_ONLY: Readonly<Record<string, string>> = {
  // Search and lists.
  "mobile/src/conversation-search.ts#SEARCH_PAGE@app/src/lib/search/queries.ts":
    "The phone's is a page of its chat search, the sidebar search's page that conversation-search-parity holds it to; the web's is a page of the new design's search menu.",
  "mobile/src/conversation-search.ts#searchText@app/src/lib/search-text.ts":
    "The phone's is what a typed search is sent as; the web's is a search read back from the address.",
  "mobile/src/inbox/inbox-row.tsx#kindIcon@app/src/components/artifacts/kind-icon.tsx":
    "The phone's is the mark for an Inbox row's kind, from the shared kindMark; the web's is an artifact kind's icon.",
  "mobile/src/tabs-model.ts#tabOf@app/src/lib/inbox/model.ts":
    "The phone's is one of the app's bottom tabs; the web's is the Inbox tab an entry is listed under.",
  "mobile/src/task-list.ts#sectionOf@app/src/components/settings-frame/places.ts":
    "The phone's is the old Tasks list's part for a server state; the web's is a Settings page's section.",
  "mobile/src/task-list.ts#sectionOf@app/src/lib/sidebar-layout/rail-order.ts":
    "The phone's is the old Tasks list's part for a server state; the web's is a Bot's section of the rail.",
  "mobile/src/tasks.ts#taskLine@app/src/lib/tasks/line.ts":
    "The phone's is a task card's Bot and status line; the web's is a task's closing words cut to one line.",
  "mobile/src/query-client.ts#readAgain@app/src/lib/channels/row-lists.ts":
    "Each app's own way to read its own query cache again, each shaped by how that app's lists load.",
  "mobile/src/when.ts#shortWhen@app/src/components/connector-cards/parts.tsx":
    "The phone's is a list row's time with Yesterday and weekdays; the web's is a connector card's time.",
  "mobile/src/imports/resume.ts#importKeyOf@app/src/lib/imports/upload.ts":
    "Each app's own key for an import of a picked file, from what that app can read of it; the server needs only that one app gives one file one key.",
  "mobile/src/imports/words.ts#countSaid@app/src/lib/channels/unread.ts":
    "The phone's is an import's counts in words; the web's is an unread count on a pill.",
  "mobile/src/imports/words.ts#reminderSaid@app/src/components/imports/import-reminder.tsx":
    "The phone's is the line under Remind me to import again; the web's is the reminder bar's sentence naming the sources due.",
  // Account and sign-in.
  "mobile/src/account-deletion.ts#beingDeleted@app/src/lib/account-deletion/being-deleted.ts":
    "The phone's says whether a deletion status means the account is going; the web's says whether the app has given way to that page. account-deletion-parity holds the phone's to the web's beingDeletedNow.",
  "mobile/src/setup-api.ts#connectAi@app/src/lib/ai-connection/mutations.ts":
    "Each app sends the same connection through its own generated client; the web's wraps OpenBot Desktop's steps around it.",
  "mobile/src/auth.ts#renewHostedSignIn@app/src/lib/auth/renewal.ts":
    "The phone's opens the hosted sign-in in the phone's sign-in browser; the web's offers it in place.",
  "mobile/src/renewal.ts#onRenewalNeedsClick@app/src/lib/auth/renewal.ts":
    "The phone's hears the sign-in path its request client reports; the web's hears a renewal offer with its page and window.",
  "mobile/src/link-company.ts#linkCompanyAccount@app/src/lib/auth/client.ts":
    "The phone's opens a one-time ticket in the system browser; the web's starts the company sign-in in the page.",
  "mobile/src/release.ts#RELEASE@shared/client-version.ts":
    "Each app's own release: the phone's from its built app config, shared/'s from the web build.",
  "mobile/src/redesign.ts#redesignOffered@app/src/routes/_authed/_app/-redesign-old-address.ts":
    "The phone's reads one deployment answer; the web's asks its query cache before a page loads.",
  // Bots and routines.
  "mobile/src/bot-settings.ts#EVERYONE@app/src/lib/agents/owners.ts":
    "The phone's is the everyone value a sharing choice sends, held by bot-settings-parity; the web's is the words for a Bot nobody owns.",
  "mobile/src/bot-settings.ts#providerName@app/src/lib/auth/client.ts":
    "The phone's names an AI provider; the web's names a sign-in provider.",
  "mobile/src/routine-schedule.ts#clockTime@app/src/components/chief-of-staff/page-frame.tsx":
    "The phone's is a routine schedule's time of day; the web's is a page header's clock.",
  "mobile/src/routine-schedule.ts#scheduleSentence@app/src/lib/import-sync/format.ts":
    "The phone's says a routine's schedule; the web's says an import sync's schedule.",
  "mobile/src/routines.ts#stoppedLabel@app/src/lib/bot-proactivity/looking.ts":
    "The phone's says why a routine stopped; the web's says why a Bot stopped looking.",
  "mobile/src/routines.ts#waitingLine@app/src/lib/tasks-list/waiting-conversations.ts":
    "The phone's is a routine run's waiting line; the web's is a waiting conversation's line in the tasks list.",
  "mobile/src/proactivity.ts#NOTE_MAX@app/src/components/bot-connectors/app-requests.tsx":
    "The phone's is the longest learned note; the web's is the longest note on an app request.",
  "mobile/src/proactivity.ts#lookLine@app/src/components/planning/records-view.tsx":
    "The phone's is a proactive look's line; the web's is a planning record's line.",
  "mobile/src/api/hold.ts#FIRST_WAIT_MS@shared/context-summary.ts":
    "The phone's is its request client's first retry wait; shared/'s is the context summary's first wait.",
  "mobile/src/api/hold.ts#LONGEST_WAIT_MS@shared/context-summary.ts":
    "The phone's is its request client's longest retry wait; shared/'s is the context summary's longest wait.",
  // Dock and chat.
  "mobile/src/approval-words.ts#appName@shared/app-name.ts":
    "The phone's passes straight to the generated copy of shared/app-name.ts, which the copy tests hold.",
  "mobile/src/dock/dock-words.ts#countWords@app/src/lib/bot-admin/overview-words.ts":
    "The phone's counts the dock's requests; the web's counts a Bot admin row's items.",
  "mobile/src/move-hold-rule.ts#ruleLabel@app/src/lib/boundaries/rules.ts":
    "The phone's is a spoken rule row's label; the web's is a boundary rule's name.",
  "mobile/src/on-screen.ts#showConversation@app/src/lib/channels/on-screen.ts":
    "The phone marks the one conversation its screen shows; the web adds an entry per screen with the tab's visibility.",
  "mobile/src/gallery/index.tsx#askedIn@app/src/lib/request-lanes.ts":
    "The phone's says where a message's questions stand; the web's runs a request in a lane.",
  "mobile/src/gallery/drawn.ts#isWebAddress@app/src/lib/web-resources.ts":
    "The phone's says whether a card's link may open; the web's says whether an address loads from another host.",
  // Setup, sends, People, activity, Inbox and the rail.
  "mobile/src/setup.ts#providerName@app/src/lib/auth/client.ts":
    "The phone's names an AI provider by its id; the web's names a sign-in provider.",
  "mobile/src/shared-conversation/people.ts#failureOf@shared/context-room.ts":
    "shared/'s reads a tool result's failure note; the phone's says why a People press failed, held by people-failure-parity.",
  "mobile/src/bot-activity.ts#kindLabel@app/src/lib/bot-routines/words.ts":
    "The web's names a routine by its source; the phone's names an activity kind.",
  "mobile/src/bot-activity.ts#kindLabel@app/src/lib/computers/sent-file.ts":
    "The web's names a file's kind from its type and name; the phone's names an activity kind.",
  "mobile/src/inbox/inbox-model.ts#clockTime@app/src/components/chief-of-staff/page-frame.tsx":
    "The page frame's says the weekday and zone; the phone's row clock is held to the web's rowWhen by inbox-model-parity.",
  "mobile/src/inbox/inbox-model.ts#clockTime@app/src/lib/routines/form.ts":
    "The web's reads a routine form's hours and minutes; the phone's is an Inbox row's time.",
  "mobile/src/inbox/inbox-model.ts#requestFor@app/src/lib/models/effort.ts":
    "The web's builds a model request; the phone's finds an Inbox entry's request.",
  "mobile/src/main-chat/api.ts#sendNewSubthread@app/src/lib/main-chat/new-subthread.ts":
    "Each app's own network steps for a blank subthread's first message: the phone calls the generated client, the web starts the run in its chat so its tools travel.",
  "mobile/src/main-chat/api.ts#readThroughOf@app/src/components/channels/opening-place.ts":
    "The phone's looks up the stored last-read message; the web's reads the newest message in the transcript.",
  "mobile/src/personal-order/rail-order.ts#groupOf@app/src/components/settings-tools/bot-app-request-cards.tsx":
    "The web's groups a Bot's app request cards; the phone's is a Bot's group in the rail, held by rail-order-parity.",
  "mobile/src/personal-order/rail-order.ts#groupOf@app/src/lib/tasks-list/groups.ts":
    "The web's groups tasks by state; the phone's is a Bot's group in the rail, held by rail-order-parity.",
  "mobile/src/personal-order/rail-order.ts#sectionOf@app/src/components/settings-frame/places.ts":
    "The web's finds a settings section from a path; the phone's is a Bot's section of the rail, held by rail-order-parity.",
  // Shared chats and runs.
  "mobile/src/run-steps.ts#kindOf@app/src/lib/copilot/next-step-tool.tsx":
    "The phone's is the kind of a Bot's step as tool-activity.tsx sorts them, held by run-steps-parity; the web's is a Next Step's kind.",
  "mobile/src/shared-conversation/offered.ts#noteSharedRefusal@app/src/lib/groups.ts":
    "The phone's is only the wiring to its own query cache; the rule it follows is words.ts sharedRefusalRereads, which shared-conversation-parity holds to the web's noteSharedRefusal.",
  "mobile/src/shared-conversation/people-rules.ts#SEARCH_DEBOUNCE_MS@app/src/components/app-sidebar/conversations-panel.tsx":
    "The phone's is the people search's wait, held by shared-conversation-parity to the web's add-people field; the sidebar's is its conversation search.",
  "mobile/src/shared-conversation/people-rules.ts#botsOf@app/src/components/settings-tools/skills-card-parts.tsx":
    "The phone's are the Bots in a conversation's members; the web's are the Bots a settings tool card names.",
  "mobile/src/shared-conversation/people-rules.ts#withBot@app/src/components/manage/audit-page.tsx":
    "The phone's adds a Bot to a new chat's To line, held by shared-conversation-parity; the web's builds the audit page's query.",
};

/**
 * Phone files that name or share a name with a web file and need nothing to hold them to it, each with why. A reason
 * says what the file does instead of copying a rule: it draws the web app's card in the phone's own components, it
 * sends the same request through the generated client, or it is in another change's hands with the test that holds it
 * arriving there. This list only shrinks: an entry that no longer needs to be here fails.
 */
const ALLOWED: Readonly<Record<string, string>> = {
  // Search and lists.
  "mobile/src/subthreads/writes.ts":
    "It sends the web's conversation writes through the phone's generated client and patches the phone's own lists; the server decides every answer.",
  "mobile/src/inbox/inbox-source.ts":
    "It reads and writes the Inbox through the phone's generated client under its own cache keys; the open-requests rule it reads by is the generated copy.",
  "mobile/src/imports/queries.ts":
    "It reads the person's imports through the phone's generated client under its own cache keys; whether an import runs is the generated copy.",
  "mobile/src/imports/upload.ts":
    "It sends a picked file through the phone's generated client; the import to carry on and the parts to send are the generated copy.",
  // Account and sign-in.
  "mobile/src/connect-ai.tsx":
    "It draws the web's AI chooser in the phone's own components; its rules are in setup.ts and ai-sign-in.ts, held there.",
  "mobile/src/onboarding/flow.tsx":
    "It draws the web's onboarding steps in the phone's own components; the steps and their order come from setup.ts.",
  "mobile/src/components/finish-picker.tsx":
    "It draws the web's finish picker in the phone's own components; its finishes and labels come from new-bot-form.ts.",
  "mobile/src/components/bot-orb.tsx":
    "It draws the web's orb with the phone's drawing library; every layer's values come from orb-layers.ts, which orb-layers.test.ts holds to the web's.",
  "mobile/src/components/app-logo.tsx":
    "It draws an app's own logo from its address and copies no rule.",
  "mobile/src/brand-logo.tsx":
    "It draws each provider's mark from the generated copy of shared/ai-provider-brands.ts.",
  // Bots and routines.
  "mobile/src/directory.ts":
    "It searches the directory, adds an app and asks an admin with the web's own requests through the phone's generated client.",
  "mobile/src/new-bot-settle.ts":
    "It gives a new Bot its apps and template skills through the phone's generated client; where and how often to try is the generated copy.",
  // Dock and chat.
  "mobile/src/main-chat/job-ended.tsx":
    "It draws the web's job-ended strip in the phone's own components; how the job ended is read by the generated copy of shared/job-end.ts.",
  "mobile/src/approval-lines.tsx":
    "It draws the web's share text and approval lines in the phone's own components; the words come from approval-words and the generated tool-name copy.",
  "mobile/src/approval-pictures.tsx":
    "It draws a waiting request's screenshots in the phone's own components, read through the generated client.",
  "mobile/src/conversation-read.ts":
    "It marks a conversation read through the generated client; the read time comes from the generated copy of shared/unread.ts.",
  "mobile/src/conversation-state.tsx":
    "It draws the conversation state line from the generated copy of shared/conversation-state.ts.",
  "mobile/src/gallery/announce.ts":
    "It sends the phone's cards through the generated client; the cards it sends are held to the web's by gallery-parity.test.ts.",
  // Markdown.
  "mobile/src/plain-markdown.ts":
    "plain-markdown.test.ts holds it to the same lines app/tests/plain-markdown.test.ts holds the web's to. No one test can load both, since each reads markdown through its own app's packages.",
  // Imports.
  "mobile/src/imports/import-result.tsx":
    "It draws the web's import screen in the phone's own components; its one rule, the line under the title, is in import-line.ts, which import-line-parity holds to the web's.",
  // Shared chats and runs.
  "mobile/src/components/held-image.tsx":
    "It draws the web's held image tile in the phone's own components; its words come from held-images.ts, which held-images-parity holds to the web's.",
  "mobile/src/shared-conversation/use-shared.ts":
    "The screen's hooks; its timings and rules are in shared-reads.ts, run-follow.ts and run-reply.ts, each held by a parity test.",
  "mobile/src/tool-names.ts":
    "It reads the short tool names through the generated client and hands them to tool-names-learn.ts, which tool-titles.test.ts holds.",
  // Open changes are editing these now. Each comes off this list once its change lands and a parity test holds it.
  "mobile/src/components/transcript.tsx":
    "Two open dock and question changes edit it now; a parity test follows once they land.",
  "mobile/src/dock/request-card.tsx":
    "An open dock question change edits it now; a parity test follows once it lands.",
  "mobile/src/dock/request-dock.tsx":
    "An open dock question change edits it now; a parity test follows once it lands.",
  "mobile/src/live-run.ts":
    "An open one-question change edits it now; a parity test follows once it lands.",
  "mobile/src/queries.ts":
    "Three open dock changes edit it now; a parity test follows once they land.",
  "mobile/src/shared-conversation/shared-conversation.tsx":
    "An open dock question change edits it now; a parity test follows once it lands.",
  "mobile/src/swap-press.ts":
    "Two open dock stop changes edit it now; a parity test follows once they land.",
};

/** An exported function or value's name, at the start of a line. */
const EXPORTED =
  /^export (?:async )?(?:function\*? ?|const |let )([A-Za-z_$][\w$]*)/gm;

/** A component (drawn, never a rule) or a hook (the app's own wiring). */
const NOT_LOGIC = /^(?:[A-Z][a-z]|use[A-Z])/;

function files(dir: string, skip: RegExp): string[] {
  return [...new Glob("**/*.{ts,tsx}").scanSync({ cwd: join(ROOT, dir) })]
    .map((file) => `${dir}/${file}`)
    .filter((file) => !skip.test(file))
    .sort();
}

function exportedNames(file: string): string[] {
  const text = readFileSync(join(ROOT, file), "utf8");
  return [...text.matchAll(EXPORTED)]
    .map((match) => match[1] as string)
    .filter((name) => !NOT_LOGIC.test(name) && !(name in NOT_A_RULE));
}

/** Who exports each name: the web app's files and shared/'s, generated code and tests left out. */
function webExports(): Map<string, string[]> {
  const owners = new Map<string, string[]>();
  const web = [
    ...files(
      "app/src",
      /(\/lib\/api\/generated\/|\.test\.tsx?$|routeTree\.gen\.ts$)/,
    ),
    ...files("shared", /(\/tests\/|\.test\.ts$|\/fixtures\/)/),
  ];
  for (const file of web) {
    for (const name of exportedNames(file)) {
      owners.set(name, [...(owners.get(name) ?? []), file]);
    }
  }
  return owners;
}

const EXTENSIONS = [".ts", ".tsx", ".js", "/index.ts", "/index.tsx"];

/** A relative import's file, from the repository's root. */
function resolved(from: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = resolve(ROOT, dirname(from), specifier);
  for (const candidate of [base, ...EXTENSIONS.map((ext) => base + ext)]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return relative(ROOT, candidate);
    }
  }
  return null;
}

/**
 * A relative path in a test: an import, or a file a test loads by its path from the test's own folder
 * (`join(import.meta.dir, "../../app/src/lib/requests/dock-order.ts")`) to run it beside the phone's.
 */
const IMPORTED = /["'](\.\.?\/[^"'\s]+)["']/g;

/** Every file each phone test imports or loads, by a path written out in it. */
function testImports(): Map<string, Set<string>> {
  const imports = new Map<string, Set<string>>();
  for (const file of files(TESTS, /^$/)) {
    const text = readFileSync(join(ROOT, file), "utf8");
    const found = new Set<string>();
    for (const match of text.matchAll(IMPORTED)) {
      const target = resolved(file, match[1] as string);
      if (target) found.add(target);
    }
    imports.set(file, found);
  }
  return imports;
}

/** What each phone file owes: the web files it shares a rule's name with, and whether it names a web file. */
type Owed = { sources: Map<string, string[]>; namesWeb: boolean };

function owed(): Map<string, Owed> {
  const owners = webExports();
  const out = new Map<string, Owed>();
  for (const file of files(
    PHONE,
    /^mobile\/src\/(shared-copy|api\/generated)\//,
  )) {
    const sources = new Map<string, string[]>();
    for (const name of exportedNames(file)) {
      for (const source of owners.get(name) ?? []) {
        if (`${file}#${name}@${source}` in SAME_NAME_ONLY) continue;
        sources.set(source, [...(sources.get(source) ?? []), name]);
      }
    }
    const namesWeb = readFileSync(join(ROOT, file), "utf8").includes(
      "app/src/",
    );
    if (sources.size > 0 || namesWeb) out.set(file, { sources, namesWeb });
  }
  return out;
}

/** What is still owed once the tests are counted: a line per web file no test holds the phone's file to. */
function unheld(
  file: string,
  debt: Owed,
  imports: Map<string, Set<string>>,
): string[] {
  const tests = [...imports.values()].filter((set) => set.has(file));
  const lines: string[] = [];
  for (const [source, names] of debt.sources) {
    if (!tests.some((set) => set.has(source))) {
      lines.push(`${source} (${names.join(", ")})`);
    }
  }
  const held = tests.some((set) =>
    [...set].some(
      (target) => target.startsWith("app/") || target.startsWith("shared/"),
    ),
  );
  if (debt.namesWeb && debt.sources.size === 0 && !held) {
    lines.push("the web file it names (app/src/...)");
  }
  return lines;
}

test("every phone copy of a web rule is generated, held by a parity test, or allowed with a reason", () => {
  const imports = testImports();
  const problems: string[] = [];
  for (const [file, debt] of owed()) {
    const lines = unheld(file, debt, imports);
    if (lines.length === 0 || file in ALLOWED) continue;
    problems.push(
      `${file} copies a web rule by hand with no parity test against: ${lines.join("; ")}. Move the rule into shared/ ` +
        "and add it to scripts/generate-mobile-shared.ts, or add a test under mobile/tests that imports both files " +
        "and runs them on the same cases. Only if it copies no rule, add it to ALLOWED with why.",
    );
  }
  expect(problems).toEqual([]);
});

test("every allowed file and name still needs its place, with a reason", () => {
  const imports = testImports();
  const debts = owed();
  const owners = webExports();
  const stale: string[] = [];
  for (const [key, reason] of Object.entries(SAME_NAME_ONLY)) {
    const [file = "", rest = ""] = key.split("#");
    const [name = "", source = ""] = rest.split("@");
    if (reason.trim().split(/\s+/).length < 4)
      stale.push(`${key}: say why in a sentence`);
    const exported =
      existsSync(join(ROOT, file)) && exportedNames(file).includes(name);
    if (!exported || !(owners.get(name) ?? []).includes(source)) {
      stale.push(
        `${key}: the two no longer share the name, so take it off SAME_NAME_ONLY`,
      );
    }
  }
  for (const [file, reason] of Object.entries(ALLOWED)) {
    if (reason.trim().split(/\s+/).length < 4)
      stale.push(`${file}: say why in a sentence`);
    const debt = debts.get(file);
    if (!debt || unheld(file, debt, imports).length === 0) {
      stale.push(`${file}: nothing is owed any more, so take it off ALLOWED`);
    }
  }
  expect(stale).toEqual([]);
});
