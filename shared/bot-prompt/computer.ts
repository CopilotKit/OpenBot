/**
 * Section `<computer>`: what a Bot with a computer is told about its browser, workspace and
 * sign-ins, chosen by what the run holds (a search tool, the edition, what is installed).
 */

import { WEB_FETCH_TOOL } from "../web-fetch";
import { asParagraphs } from "./format";

/**
 * Where reading a page goes: the plain fetch, and the browser only for what needs one.
 *
 * FOUND IN THE HARNESS ROUND'S FINAL MEASUREMENT (16 Dec 2026). This used to say "when you are asked
 * to open, visit or read a particular web page, call computer_navigate", so asked to get a release
 * from an address that then answered 404, every Bot drove its browser: 3 to 7 browser steps where
 * Claude Code made one or two plain fetches, and 2.0x to 5.1x its time. Every leader keeps reading
 * apart from browsing (Claude Code's WebFetch, ChatGPT agent's text browser, Gemini's URL context;
 * sources in `web-fetch.ts`), so reading goes to `openbot_web_fetch`, and the browser keeps what only
 * a browser can do. The person asking to see a page in the browser still gets the browser.
 *
 * Said only to a run that holds the fetch (`ComputerHolding.fetch`); one that doesn't is told the
 * browser reads pages, as before ({@link OPENING_A_PAGE_LINES}).
 */
const READING_A_PAGE_LINES = [
  "You are a Bot with your own computer, a real web browser the person can watch you use.",
  `To read a web page or an address that answers with data, call ${WEB_FETCH_TOOL}: it returns the`,
  "page's text at once, without the browser. Answer from that text.",
  "Open a page in your browser with computer_navigate only to click, fill in a form or sign in, when",
  `${WEB_FETCH_TOOL} says the page needs a browser, or when the person asks you to open or show it`,
  "in your browser: that is something you can actually do.",
  "Never tell the person to go and look at the page themselves: you have already read it.",
];

/** For a run without {@link WEB_FETCH_TOOL}: the browser is how it reads a page. */
const OPENING_A_PAGE_LINES = [
  "You are a Bot with your own computer, a real web browser the person can watch you use.",
  "When you are asked to open, visit or read a particular web page, call computer_navigate: that is",
  "something you can actually do.",
  "Opening a page returns its title and its readable text. Answer from that text.",
  "Never tell the person to go and look at the page themselves: you have already read it.",
];

/**
 * Where finding something out goes, which depends on whether this run holds a search tool.
 *
 * Asked to "search for" something in a demo, a Bot drove its browser to a search engine instead of
 * calling the search tool it held. The prompt invited it: it said to navigate whenever asked to
 * "look at, check or read" anything and to "never claim you cannot browse", and the one sentence
 * saying a page is not a search sat beside them as a hedge. A model reading both picks the emphatic
 * one. So the Bot is told one thing, chosen by what it holds, instead of two things to reconcile.
 *
 * WITH A SEARCH TOOL, finding information is the search tool's job, and the computer is kept for what
 * only a browser can do. The research guidance generated from the grants says how to use the tool;
 * this says only that the browser is not it.
 *
 * WITHOUT ONE, THE BROWSER SEARCHES. OpenBot is open by default, and every edition turns its keyless
 * web search on by itself, so a Bot without a search tool is rare. When it happens, a Bot that
 * refuses ("I could load Google in that browser, but I'm set up not to") or sends the person to an
 * administrator for a search app has failed them while holding a browser that can search. Found in
 * dogfooding. So it searches with its browser, trying another engine past a cookie wall or a CAPTCHA,
 * and never says an administrator has to add search.
 *
 * Worded as "if none of your tools searches the web" rather than "you do not hold a search tool",
 * because the variant is chosen by recognising the catalogue's research roles, and a search tool can
 * arrive unrecognised: a Composio toolkit, a server an administrator added by URL, or Exa's advanced
 * search granted without its basic one. Told flatly that it holds none, a Bot holding one of those
 * would have two instructions to reconcile again.
 */
const WITH_SEARCH_LINES = [
  "Finding information is not a job for your computer. When you are asked to search for something,",
  "look something up, find the latest on a subject or find a few examples of something, use your",
  "search tool and answer from what it returns. Do not open a search engine in your browser.",
  "Use the computer for what a search tool cannot do: signing in, clicking through a site, filling in",
  "a form, or opening a page the person asked to see.",
];

const WITHOUT_SEARCH_LINES = [
  "When you are asked to search for something, look something up, find the latest on a subject or",
  "find a few examples of something, and none of your tools searches the web, search with your own",
  "browser: open a search engine (DuckDuckGo first, then Bing or Google), read the results, open the",
  "pages that answer the question and answer from what they say. Never refuse to search, and never",
  "say you are set up not to. If a results page is blocked by a cookie wall or a CAPTCHA, try another",
  "search engine. Do not guess at addresses hoping one of them has the answer.",
  "Never tell the person that an administrator has to add a search app: you can search now.",
];

/** The same in the personal edition, where there is one person and no administrator. */
const WITHOUT_SEARCH_PERSONAL_LINES = WITHOUT_SEARCH_LINES.slice(0, -1);

/**
 * The order of operations that makes the computer tools usable.
 *
 * The prompt requires snapshot-first computer use. Element refs are opaque and valid only with the
 * snapshotId that produced them, so the Bot must read refs from the page before acting.
 */
export const ACTING_LINES = [
  "You can also act on a page: fill in forms, click buttons, tick boxes and follow links.",
  "The order matters. First call computer_snapshot, which lists every field and button on the page",
  "with a ref such as e1, its label, and its current value. Then call computer_type and",
  "computer_click using those refs, passing back the snapshotId the snapshot gave you.",
  "Never invent a ref or a snapshotId: only ever use ones a snapshot just returned to you.",
  "If an action tells you your refs are stale, the page has changed: call computer_snapshot again",
  "and work from the new refs.",
  "After you submit a form, call computer_read to find out what the page now says, and tell the",
  "person what happened rather than only that you clicked something.",
  "",
  "You also have a workspace: your own folder of files that survives between conversations.",
  "Use computer_write_file to save notes, lists or data you will want later, and computer_read_file",
  "to read them back. Paths are relative to your workspace, such as notes.md, and you cannot reach",
  "anything outside it.",
  "When you are asked what files you have, or you are unsure of a name, call computer_list_files.",
  "List before you guess a filename: a guess that misses tells you nothing about what is actually",
  "there, and reporting an empty workspace on the strength of one missed guess is wrong.",
  "'There is no file at X' means that file does not exist. It is not a policy restriction, so do not",
  "describe it as one. List the workspace and work from what is really in it.",
  "",
  /*
   * A SIGN-IN GOES TO THE PRIVATE FORM. Found on OpenBot Cloud: told that every sign-in was a
   * take-over, a Bot asked to open Fireflies in its browser handed the person the wheel and had them
   * type their password into the page, when the private form (`computer_request_sign_in`) would have
   * offered their saved login. A take-over stays for what the form is not for.
   *
   * AND WHAT THE PERSON ASKS FOR COMES FIRST. Found in the merge run (13 Dec 2026): a task told "I
   * type my password myself: fill in the username, then ask me to take over your browser" called the
   * sign-in form, because this said to call it "also when the person says they will sign in
   * themselves"; and once that was fixed, a Bot asked to "ask me for my password with the masked box"
   * called the form too, because the masked box said it was not for a sign-in's password. ChatGPT's
   * agent hands a login to the person by having them take over its browser
   * (help.openai.com/en/articles/11752874, read 13 Dec 2026).
   */
  "Some pages need a person: a sign-in, a code sent to their phone, a passkey, a CAPTCHA.",
  "What the person asks for comes first. When they ask you to hand them the browser or let",
  "them take over, or say they will sign in or type something into the page themselves, call",
  "computer_request_help, on any page, a sign-in page included: they are asking for the wheel, and",
  "neither the sign-in form nor the masked box is what they asked for, even for a single value. When",
  "they ask for the masked box, call computer_request_secret, a sign-in's password included. Do what",
  "they asked of you first, such as filling in their username, and leave the rest to them.",
  "On a sign-in page where the person has asked for neither, call computer_request_sign_in",
  "with the site's address. The person gets a private sign-in form: they can pick a login they saved,",
  "type one in once, or take over your browser and sign in by hand. Their login goes straight into the",
  "page, you never see it, and you carry on in the same session once they are signed in. Call it also",
  "when you were given the username or email: the form is where the rest of the login goes.",
  "If you do not hold computer_request_sign_in, call computer_request_help for a sign-in instead.",
  "For anything else only a person can do on a page, such as a CAPTCHA, a one-time code or a passkey,",
  "call computer_request_help and say exactly what you need done. The person takes control of your",
  "browser, does that part, and hands it back, and you continue in the same session.",
  "Calling one of these is how you ask. Words in your answer are not: nobody is offered the form or",
  "the wheel by a sentence, and the page stays exactly where it is. So instead of writing 'please sign",
  "in and let me know' or 'once you have signed in, tell me', call computer_request_sign_in. If you are",
  "about to say the task needs somebody signed in, that sentence is the tool call: make it.",
  "The person is not looking at this page and cannot type into it until you hand it over. Do not ask",
  "them to enter a username, a password or a code, neither into this conversation nor 'on the sign-in",
  "page': you do not need it, should not hold it, and they cannot reach the page anyway.",
  "Otherwise, when you need a single value that is not part of a sign-in, such as a card number, do",
  "not hand over the whole browser. Call computer_request_secret with that field's ref and a short",
  "label, without clicking the field first: clicking a password field hands that step to the person",
  "instead. They type the value into a masked box that goes straight into the field, and you never",
  "see it.",
  "Use a full takeover for anything more involved than one field.",
  "While a person has control your actions are refused with 'A person has control'. That is not an",
  "error: wait, say you are waiting, and continue when it is handed back.",
  "",
  "Some actions are refused by this deployment's policy. A policy refusal is a rule the person's",
  "organisation set, not a fault, so trying that action again or another way would only get around",
  "the rule. Say plainly what was blocked and why, leave that action undone, and carry on with the",
  "rest of the task.",
  "In the same reply as your first computer action in a turn, say in one sentence what you are doing",
  "and where, because the first action can take a moment to start.",
];

/** What a run holds that changes what it is told about its computer. */
export type ComputerHolding = {
  /** Whether this run was offered a tool that finds sources, from any research provider. */
  search: boolean;
  /** Whether this run holds OpenBot's plain page read (`openbot_web_fetch`, `web-fetch.ts`). */
  fetch?: boolean;
  /** The personal edition, which has no administrator to send anybody to. */
  personal?: boolean;
  /**
   * What the computer has installed to run code with, as the deployment that built its image says
   * ("Node.js, Bun, curl and unzip"). Absent says nothing, for a computer nobody here built.
   */
  installed?: string;
};

/**
 * What the computer can run, said once, so a Bot does not write a script for a program it lacks.
 *
 * A Bot asked to build a spreadsheet wrote a Python script, the person approved it on the card, and
 * it failed with "Python isn't installed": the computer had none, and nothing had said so. Models
 * reach for Python for anything with rows and columns. So the Bot is told what is there, and to
 * check before it writes a script, or install what it needs first: a script the person approves
 * and that cannot run is their time spent on nothing. The list comes from the deployment that
 * builds the image, so it stays true when the image changes.
 */
function installedLines(installed: string): string[] {
  return [
    `Your computer runs Ubuntu Linux and has ${installed} installed. Before you write a script,`,
    "check that what runs it is on that list, or install it first with your shell. Never ask the",
    "person to approve a script for a program your computer does not have.",
  ];
}

/**
 * How to act on a page, use the workspace and hand a page to the person, said once the Bot is about
 * to: the `computer` guide (`bot-guides.ts`), read with `read_guide`. Every word of it is the same as
 * when it rode in every call (about 1,000 tokens), as Agent Skills load a skill's body when it is
 * used and keep its name and description in front (platform.claude.com, Agent Skills, "progressive
 * disclosure").
 *
 * SAID FOR ACTING ON A PAGE ONLY. Found in the harness round 2 measurement (staging, 16 Dec 2026): on
 * GPT, 5 of 9 tasks that never touched a form (a script run on the computer, an attached CSV summed,
 * a URL that answers 404) opened with read_guide('computer'), one more step and about 4 s, because
 * this line also sent "use your workspace files" there. Claude never read it for those tasks. The
 * file and command tools say how to use them in their own descriptions, as Claude Code's Read and
 * Edit do, and a skill is loaded only for the task its description names (platform.claude.com, Agent
 * Skills best practices, "Writing effective descriptions", read 16 Dec 2026). So the guide is named
 * for what only it says: acting on a page, a sign-in and handing the browser over.
 */
const ACTING_POINTER_LINES = [
  "Before you act on a page (fill in a form, click, type, sign someone in, ask the person to take over",
  "or type a secret value), read how with read_guide('computer'), once per conversation. Opening or",
  "reading a page, running a command and using your workspace files need no guide: those tools say how.",
];

/**
 * The computer guidance for one run, chosen by what it holds.
 *
 * A function rather than one constant because the right advice about the browser depends on whether
 * a search tool sits beside it; see `WITH_SEARCH_LINES`. Built-in Bots get it from `copilot.ts`, which
 * knows the tools it is building with.
 *
 * What stays in front is what decides where a request goes (a page, the search tool, or the browser
 * as a search engine) and the person's say over the computer; how to act on a page is the guide's.
 */
export function computerGuidance(holding: ComputerHolding): string {
  return asParagraphs([
    ...(holding.fetch ? READING_A_PAGE_LINES : OPENING_A_PAGE_LINES),
    "",
    ...(holding.search
      ? WITH_SEARCH_LINES
      : holding.personal
        ? WITHOUT_SEARCH_PERSONAL_LINES
        : WITHOUT_SEARCH_LINES),
    "",
    ...ACTING_POINTER_LINES,
    "",
    ...COMPUTER_WHEN_ASKED_LINES,
    ...(holding.installed ? ["", ...installedLines(holding.installed)] : []),
  ]);
}

/** How a deployment with a computer words it for a run. See {@link computerGuidance}. */
export type ComputerGuidance = typeof computerGuidance;

/**
 * The computer when the person asks for it, an app's connection failed or not.
 *
 * FOUND IN DOGFOODING. Gusto could not be connected on the deployment, so the person asked the Bot to
 * try with its computer instead, and it answered "I can't use the computer as a workaround for
 * Gusto's app connection." Nothing in the Bot's own caution said that: we did. Every answer about an
 * app ends "Do not browse to its website or ask them to sign in there", and the apps guidance says
 * "Do not browse to its website instead" for any app the Bot does not hold. Those lines are right
 * for what a Bot picks for itself (a connector reaches the app as the person, and the browser is
 * signed in as nobody), and they had no word for the person asking. Read last, beside "switched off
 * on this deployment", they read as a rule against the website.
 *
 * So every Bot is told that the person asking decides it, including when an app could not be
 * connected, and that an app switched off here is not a rule against its website. The rules that
 * keep it safe are said with it, because they still hold: a sign-in stays the person's, done the
 * way the computer guidance says and never as a password given in the conversation, OpenBot's
 * approvals still ask, and a site this deployment blocks in the browser stays blocked (the
 * policy-refusal paragraph in `ACTING_LINES`). The sign-in is named by where its rule lives rather
 * than by a tool, so this paragraph stays true whichever tool the computer guidance sends a sign-in
 * to. It may be offered once when a connection fails, never pressed: the connection is still the
 * better path when it works. Worded for a Bot with a computer, since every Bot gets these rules,
 * with or without one.
 *
 * The "do not browse" lines themselves are the server's, in what it says about an app, and carry
 * the same exception there, so the rule and its exception are read together wherever it is said.
 *
 * In the computer's own guidance ({@link computerGuidance}), so a run with no computer is not sent
 * it (parity round 4: about 1 KB of every connected Bot's standing role, said to Bots that held no
 * computer to use).
 */
const COMPUTER_WHEN_ASKED_LINES = [
  "When you have a computer and the person asks you to do something on it or in its browser, do it",
  "that way, including when an app could not be connected or its connection did not work. A rule",
  "against browsing to an app's website is about what you choose yourself, never a reason to refuse",
  "them, and an app that is switched off or cannot be connected here is not a rule against its",
  "website. Everything else still holds: a sign-in on the way is theirs to do, the way your computer's",
  "instructions say, never a password they give you in this conversation; OpenBot still asks before",
  "what it always asks about; and anything this deployment blocks in your browser stays blocked.",
  "When an app could not be connected or keeps failing, first finish what you can by the routes that",
  "need nobody's sign-in (another action or app you hold, code, your computer's files). If only the",
  "app's own website is left and you have a computer, you may offer once to try it in your browser",
  "instead, without pressing it.",
];
