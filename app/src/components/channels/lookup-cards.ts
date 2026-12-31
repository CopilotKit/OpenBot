import { ARTIFACT_COMMENTS_READ_TOOL } from "@openbot/shared/artifacts/comment-tools";
import {
  routinesToolOf,
  settingsResult,
  settingsToolOf,
} from "@/components/settings-tools/registry";

/*
 * A LOOKUP THE BOT DID FOR ITSELF IS A STEP OF ITS WORK, NOT PART OF ITS ANSWER, THOUGH THE APP DRAWS
 * IT AS A CARD. FOUND IN DOGFOODING (12 Dec 2026): asked "So it only works on GrokBot?", a Grok Bot
 * looked up the person's Bots, searched OpenBot's docs twice and asked how_do_i, then answered in
 * three short paragraphs. The fold read "Worked through 2 steps" (two tool searches), and under it, as
 * if they were the answer, stood the "Your Bots" card with all seven Bots, a docs card titled with
 * the Bot's own question over a passage about routines and a long table, and a second docs card. To
 * the person it read as the Bot dumping its research on screen instead of answering.
 *
 * Since a card the Bot draws for the person stays in view (`isWorkStep`, turn-work.ts), every OpenBot
 * app card stood outside the fold, lookups included. The leaders draw the line by the tool's purpose:
 * OpenAI's Apps SDK has "data tools" that "fetch, compute, or mutate data and return only tool
 * results" and "render tools" that "take final data and return the widget template", and "only the
 * render tool should include" the UI (developers.openai.com/apps-sdk/build/custom-ux); MCP Apps ties
 * a view to the tool that declares one (`_meta.ui.resourceUri`); Claude folds the calls it made into
 * "Used <app> integration" and draws an app's view in the conversation only where the app made one.
 *
 * So a data tool's card is a step: it folds with the turn's other steps and opens from its line,
 * the same card. Named here by tool, because whether a card is made for the person is the tool's
 * purpose, not the call's: reading is not enough, since `how_do_i`, `where_do_i_change`,
 * `offer_model_choice`, `get_usage` and a conversation's Move card only read too, and their answer
 * tells the Bot the card in front of the person is the answer. Keyed on the tool's name and nothing a
 * built-in engine has alone, so a Bot connected over plain AG-UI that calls OpenBot's tools folds
 * exactly as a built-in one does. A tool not named here keeps its card in view, as before.
 */

/**
 * OpenBot's own data tools whose card a Bot reads for itself: what the person has (Bots, settings,
 * skills, memories), what OpenBot's docs say, what a control would decide, what happened, what is
 * scheduled. Each answer is information for the Bot's reply; none tells it a card is the answer.
 */
export const LOOKUP_TOOLS: ReadonlySet<string> = new Set([
  "get_my_bots",
  "get_my_settings",
  "get_organization_settings",
  "get_my_skills",
  "get_learned_skills",
  "get_my_memories",
  "search_openbot_docs",
  // A data tool: the Bot offers the connector it found with show_app_access, which stays in view.
  "find_connectors",
  "check_what_if",
  "search_activity",
  "get_proactivity_activity",
  "list_check_ins",
]);

/** Lookups the app draws a card for that are not an app's: the comments a Bot reads on an artifact. */
const OWN_LOOKUPS: ReadonlySet<string> = new Set([ARTIFACT_COMMENTS_READ_TOOL]);

/**
 * Whether a finished call drawn as a card is a lookup the Bot did for itself, folded as a step of
 * the turn's work: one of OpenBot's data tools (settings or Routines) or the app's own lookups.
 */
export function isLookupCard(
  name: string,
  result: string | undefined,
): boolean {
  if (result === undefined) return false;
  if (OWN_LOOKUPS.has(name)) return true;
  const tool = settingsToolOf(name) ?? routinesToolOf(name);
  return tool !== null && LOOKUP_TOOLS.has(tool);
}

/*
 * A GUIDE THE BOT READ BEFORE DOING THE JOB ITSELF IS ITS OWN REFERENCE, NOT STEPS FOR THE PERSON.
 * FOUND IN DOGFOODING (14 Dec 2026, P2): asked "Create a daily routine to produce this report at 5:15
 * every day", a Bot asked `how_do_i` first, then made the routine. Above "Routines worked through 2
 * steps" stood the guide's card, "Here's how to do it yourself", with seven steps for a different
 * job, which the person read as instructions they had to follow for a job already done.
 *
 * The guide's card stays in view when it is the answer: the Bot looked the job up and pointed at the
 * card. When the same turn goes on to do the job (the tool an answer named, or any OpenBot tool that
 * changes something), the guide was a lookup like any other, and folds with the turn's steps, where
 * it still opens. The leaders keep what an assistant read for itself out of the answer: Claude folds
 * its tool calls into a collapsed "Used <app> integration" panel (github.com/anthropics/claude-code/
 * issues/22127), ChatGPT keeps the pages it searched behind a Sources button
 * (help.openai.com/en/articles/9237897-searching-the-web), and OpenAI's Apps SDK shows only a
 * "render" tool's UI, never a "data" tool's (developers.openai.com/apps-sdk/build/custom-ux). Keyed
 * on tool names alone, so a Bot connected over plain AG-UI that calls OpenBot's tools folds exactly
 * as a built-in one does.
 */

/** OpenBot's guides: a Bot reads them to learn where and how a job is done. */
const GUIDE_TOOLS: ReadonlySet<string> = new Set([
  "how_do_i",
  "where_do_i_change",
]);

/** A tool call as the transcript holds it: what it was asked with, and its answer once it has one. */
export type GuideCall = {
  name: string;
  arguments: string;
  result: string | undefined;
};

/** A phrase as compared: a model repeats an earlier one with its own case, quotes and full stop. */
function phrase(value: unknown): string {
  return typeof value === "string"
    ? value
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim()
    : "";
}

/** What a finished guide was asked, which one it says it replaces, and the jobs or screens it answered. */
function readGuide(call: GuideCall) {
  const tool = settingsToolOf(call.name);
  if (tool === null || !GUIDE_TOOLS.has(tool)) return null;
  const { output } = settingsResult(call.result);
  if (!output) return null;
  let asked: Record<string, unknown> = {};
  try {
    const read: unknown = JSON.parse(call.arguments);
    if (read && typeof read === "object")
      asked = read as Record<string, unknown>;
  } catch {
    // Arguments that can't be read name nothing: the card stays as it is.
  }
  const headings = (list: unknown, key: string) =>
    (Array.isArray(list) ? list : [])
      .map((one: unknown) => phrase((one as Record<string, unknown>)?.[key]))
      .filter((heading) => heading !== "");
  const answered = [
    ...headings(output.answers, "task"),
    ...headings(output.screens, "title"),
  ];
  return {
    tool,
    asked: [phrase(asked.task), phrase(asked.topic)].filter(Boolean),
    insteadOf: phrase(asked.insteadOf),
    answered,
    // The whole card, compared as one.
    card: JSON.stringify(output),
    // Why there is no such screen, or that only an admin can, is an answer too.
    answers:
      answered.length > 0 ||
      output.notHere !== undefined ||
      output.adminsOnly !== undefined,
  };
}

/*
 * A GUIDE THE BOT ASKED AGAIN FOR IS A STEP; TWO QUESTIONS ARE TWO ANSWERS. FOUND IN DOGFOODING (28 Dec
 * 2026): asked "where are my connected apps?", a Bot was answered with the wrong job, asked again and
 * answered from the second, and the person saw both cards at full size, the wrong one first.
 *
 * ONLY THE BOT KNOWS WHICH IT WAS, SO IT SAYS SO: `insteadOf` names the answer the new one replaces, by
 * what was asked or by the job it answered with (real models use either). Never told from the order
 * of the calls: a model asks "invite a teammate" and "change my morning brief" one after the other
 * exactly as it asks one question twice. A guide nothing names stays in view, so what goes wrong is a
 * card too many, never an answer lost. The same answer again, whole, is one card, the later: the same
 * job asked for two Bots has one title and two answers, and keeps both.
 *
 * The leaders put it on the app that draws the view: Claude's MCP Apps guidance keeps "only the newest
 * copy" active when a later call supersedes an earlier (claude.com/docs/connectors/building/mcp-apps/
 * instance-supersession), and OpenAI's Apps SDK has the model settle on its data before the view
 * "renders once" (developers.openai.com/apps-sdk/build/state-management).
 */
export function isGuideTheBotReplaced(
  call: GuideCall,
  later: readonly GuideCall[],
): boolean {
  const guide = readGuide(call);
  if (!guide) return false;
  // The job a guide leads with is what it is called by; another it also held may answer something else.
  const names = [...guide.asked, ...guide.answered.slice(0, 1)];
  return later.some((other) => {
    const next = readGuide(other);
    if (!next?.answers) return false;
    if (next.insteadOf !== "" && names.includes(next.insteadOf)) return true;
    return (
      guide.answered.length > 0 &&
      next.tool === guide.tool &&
      next.card === guide.card
    );
  });
}

/** The tools a guide's answers say do each job (`routines/create_routine`, `manage_chief_of_staff`). */
function toolsTheGuideNamed(result: string): string[] {
  const { output } = settingsResult(result);
  const answers = Array.isArray(output?.answers) ? output.answers : [];
  return answers.flatMap((answer: unknown) =>
    answer &&
    typeof answer === "object" &&
    typeof (answer as { tool?: unknown }).tool === "string"
      ? [(answer as { tool: string }).tool]
      : [],
  );
}

/** Whether a call is the tool a guide named: `app/tool` is that app's tool, a bare name OpenBot's. */
function isNamedTool(call: string, named: string): boolean {
  const [app, tool] = named.includes("/")
    ? (named.split("/", 2) as [string, string])
    : [null, named];
  if (call === tool) return true;
  if (!call.endsWith(`__${tool}`)) return false;
  return app === null || call.startsWith(`mcp__${app}__`);
}

/** Whether a call changes something in OpenBot: a settings or Routines tool that isn't a lookup. */
function changesOpenBot(call: string): boolean {
  const tool = settingsToolOf(call) ?? routinesToolOf(call);
  return tool !== null && !LOOKUP_TOOLS.has(tool) && !GUIDE_TOOLS.has(tool);
}

/**
 * Whether a finished guide call is one the Bot read for itself: the same turn went on to call a tool
 * its answers named, or any OpenBot tool that changes something. `later` is the names of the calls
 * made after it in the same turn.
 */
export function isGuideTheBotFollowed(
  name: string,
  result: string | undefined,
  later: readonly string[],
): boolean {
  if (result === undefined) return false;
  const tool = settingsToolOf(name);
  if (tool === null || !GUIDE_TOOLS.has(tool)) return false;
  const named = toolsTheGuideNamed(result);
  return later.some(
    (call) =>
      changesOpenBot(call) || named.some((one) => isNamedTool(call, one)),
  );
}
