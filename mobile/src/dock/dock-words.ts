/**
 * What the dock says about the requests it shows, kept apart from drawing so it is tested on real requests
 * (tests/dock-order.test.ts): the count, a row's title, an approval's answers in the order the card offers them, a
 * paused run's, and a question in parts answered as one text, as the web app's dock says them.
 */
import type { BotRequest, QuestionPart } from "../api/generated/model";
import {
  type ApprovalActionWords,
  DECISION_WORDS,
  decisionLabel,
  type PhoneDecision,
} from "../approval-words";
import { leadOf, plainMarkdown } from "../plain-markdown";
import {
  isPauseVerdict,
  PAUSE_ANSWERS,
  PAUSE_ORDER,
  type PauseChoice,
} from "../run-paused";

/** "1 request", "3 requests". */
export const countWords = (n: number) =>
  n === 1 ? "1 request" : `${n} requests`;

/**
 * What a screen reader hears once when the count changes: how many wait and what the selected one is, or that none
 * does any more. Nothing when the count didn't change.
 */
export function countNews(
  before: number,
  now: number,
  selected: string | undefined,
): string | null {
  if (now === before) return null;
  if (now === 0) return before > 0 ? "No more requests." : null;
  return `${countWords(now)} pending.${selected ? ` ${selected}` : ""}`;
}

/**
 * What the dock says when the list couldn't be read, as the web app's dock says it: with requests already known, that
 * some may be missing; with none, only that it couldn't load. Never "no requests": a failed read is no all-clear.
 */
export const loadFailedWords = (known: boolean) =>
  known
    ? "Couldn't load all requests. Some may be missing."
    : "Couldn't load all requests.";

/**
 * A request's subject in one line, as a row, a title or a screen reader says it: the plain words of
 * what the Bot wrote, never its `**` or its "- ". The server gives a question's words whole as the
 * subject, markdown and all.
 */
export const subjectLine = (request: Pick<BotRequest, "subject">) =>
  plainMarkdown(request.subject);

/**
 * What a request says under its heading, in markdown: the subject's words past its first paragraph
 * (a list of the choices, say), then the message. A card heads itself with the first paragraph.
 */
export const askedUnder = (request: Pick<BotRequest, "subject" | "message">) =>
  [leadOf(request.subject).rest, request.message?.trim()]
    .filter(Boolean)
    .join("\n\n");

/** A row's title in the list: its subject, with its work's title when another row has the same subject. */
export function rowTitle(
  request: Pick<BotRequest, "subject" | "job">,
  subjects: readonly (string | undefined)[],
): string {
  return subjects.filter((one) => one === request.subject).length > 1 &&
    request.job?.title
    ? `${subjectLine(request)} · ${request.job.title}`
    : subjectLine(request);
}

export type DecisionWords = { decision: PhoneDecision; label: string };

/**
 * An approval's answers, as its card offers them: the first that isn't no is the one a person most often gives, no
 * stays one press away, and the remembered allowances wait behind More. Only the decisions the request takes
 * (`allowedDecisions`), and only those this app knows.
 */
export function approvalDecisions(
  request: Pick<BotRequest, "allowedDecisions" | "approval">,
): {
  primary?: DecisionWords;
  deny?: DecisionWords;
  more: DecisionWords[];
} {
  const action = request.approval?.action as ApprovalActionWords | undefined;
  const known: PhoneDecision[] = [
    "allow_once",
    "allow_conversation",
    "allow_always",
    "deny",
    "handled",
  ];
  const decisions = (
    request.allowedDecisions ??
    request.approval?.allowedDecisions ??
    []
  )
    .filter((one): one is PhoneDecision => known.includes(one as PhoneDecision))
    .map((decision) => ({
      decision,
      label: action
        ? decisionLabel(action, decision)
        : DECISION_WORDS[decision].label,
    }));
  const primary = decisions.find((one) => one.decision !== "deny");
  const deny = decisions.find((one) => one.decision === "deny");
  return {
    ...(primary ? { primary } : {}),
    ...(deny ? { deny } : {}),
    more: decisions.filter((one) => one !== primary && one !== deny),
  };
}

/** A paused run's answers, in the order its verdict puts them, in the words its card in a conversation uses. */
export function runChoices(
  request: Pick<BotRequest, "allowedChoices" | "pausedRun">,
): { choice: PauseChoice; label: string }[] {
  const allowed = (request.allowedChoices ?? []).filter(
    (one): one is PauseChoice => one === "keep_going" || one === "stop",
  );
  const verdict = request.pausedRun?.verdict;
  const order: readonly PauseChoice[] = isPauseVerdict(verdict)
    ? PAUSE_ORDER[verdict]
    : ["keep_going", "stop"];
  return order
    .filter((choice) => allowed.includes(choice))
    .map((choice) => ({ choice, label: PAUSE_ANSWERS[choice].label }));
}

/**
 * A question asked in parts, answered as one text, a line per part: "Region: EMEA, APAC". A part left empty says so
 * with nothing after its header, as the web app sends it.
 */
export function partsAnswer(
  parts: readonly Pick<QuestionPart, "header">[],
  given: readonly (readonly string[])[],
): string {
  return parts
    .map((part, index) => {
      const said = (given[index] ?? [])
        .map((value) => value.trim())
        .filter(Boolean);
      return `${part.header}: ${said.join(", ")}`;
    })
    .join("\n");
}
