import { Badge, type Tone } from "@/components/gallery/frame";
import {
  type Icon,
  IconBook,
  IconCheck,
  IconShare,
  IconSparkles,
} from "@/components/icons";
import { SHARING_CHOICES } from "@/components/settings/learning-sharing";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { APPROVED_NOT_WRITTEN } from "@/lib/learning/display";
import { proposalState, skillTitle } from "@/lib/learning/display";
import { CardRows, ChangeRows } from "./admin-card-parts";
import { changeViewOf } from "./admin-tool-results";
import type { SettingsApprovalBody, SettingsToolCardProps } from "./registry";
import {
  SettingsChangeCard,
  type SettingsChangeState,
} from "./settings-change-card";
import {
  isObject,
  Reach,
  SwitchLook,
  screenLinkOf,
  text,
} from "./skills-card-parts";

/**
 * `review_learned_skills`, drawn: a skill OpenBot proposed, approved or rejected; a learned skill
 * opened to every Bot or kept to the person's own; a request to share one approved or declined; and
 * the switches and choices of Automatic learning. A skill reads as Skills and its review read one:
 * its name, what it does, whose recordings it came from. A setting reads as its row on the screen,
 * with its switch or the choice made.
 *
 * Publishing a skill to every Bot (approving one for the organization, approving a request to share
 * one, or opening your skills to everyone's Bots) says who it reaches before anything else.
 */

type Action =
  | "approve"
  | "reject"
  | "set_sharing"
  | "open_skill"
  | "close_skill"
  | "ask_to_share"
  | "auto_approve"
  | "turn_on_learning"
  | "turn_off_learning"
  | "set_who_approves"
  | "approve_sharing"
  | "decline_sharing"
  | "learn_now";

const ACTIONS = new Set<string>([
  "approve",
  "reject",
  "set_sharing",
  "open_skill",
  "close_skill",
  "ask_to_share",
  "auto_approve",
  "turn_on_learning",
  "turn_off_learning",
  "set_who_approves",
  "approve_sharing",
  "decline_sharing",
  "learn_now",
]);

const actionOf = (value: unknown): Action | null =>
  typeof value === "string" && ACTIONS.has(value) ? (value as Action) : null;

type Subject = {
  kind: "proposal" | "learned_skill" | "sharing_request" | "setting" | "run";
  title: string;
  description: string | null;
  person: string | null;
};

const KINDS = new Set([
  "proposal",
  "learned_skill",
  "sharing_request",
  "setting",
  "run",
]);

function subjectOf(value: unknown): Subject | null {
  if (!isObject(value) || !text(value.title)) return null;
  return {
    kind: KINDS.has(String(value.kind))
      ? (value.kind as Subject["kind"])
      : "setting",
    title: text(value.title),
    description: text(value.description) || null,
    person: text(value.person) || null,
  };
}

/** Is it on? For a switch, from what was asked before there is an answer. */
function onOf(action: Action | null, value: unknown): boolean | null {
  if (action === "turn_on_learning") return true;
  if (action === "turn_off_learning") return false;
  if (action === "auto_approve" || action === "open_skill") {
    if (value === "on" || value === "true" || value === true) return true;
    if (value === "off" || value === "false" || value === false) return false;
    return action === "open_skill" ? true : null;
  }
  if (action === "close_skill") return false;
  return null;
}

/** The card's title, the same while it waits, once it ran, and once it was refused. */
export function reviewTitle(
  action: Action | null,
  scope: "mine" | "organization",
  value: unknown,
): string {
  switch (action) {
    case "approve":
      return scope === "organization"
        ? "Approve and publish a proposed skill"
        : "Approve a proposed skill";
    case "reject":
      return "Reject a proposed skill";
    case "set_sharing":
      return "Choose who else's Bots use your skills";
    case "open_skill":
      return "Open a skill to every Bot";
    case "close_skill":
      return "Keep a skill to your own Bots";
    case "ask_to_share":
      return "Ask to share a skill";
    case "auto_approve":
      return onOf(action, value) === false
        ? "Turn off automatic approval"
        : "Turn on automatic approval";
    case "turn_on_learning":
      return "Turn on automatic learning";
    case "turn_off_learning":
      return "Turn off automatic learning";
    case "set_who_approves":
      return "Choose who approves learned skills";
    case "approve_sharing":
      return "Share a skill with every Bot";
    case "decline_sharing":
      return "Decline a request to share";
    case "learn_now":
      return "Learn now";
    default:
      return "Review learned skills";
  }
}

/**
 * Whether an approval's skill isn't written yet: the result says it was approved and names no
 * published skill (`publishedSkillId` null), as on Intelligence 0.18, where the skill is written
 * after the approval. A result from before the field existed says nothing, and reads as it always did.
 */
export function approvedNotWritten(output: unknown): boolean {
  if (!isObject(output) || !Object.hasOwn(output, "publishedSkillId"))
    return false;
  return (
    proposalState({
      status: text(output.status),
      publishedSkillId: output.publishedSkillId as string | null,
    }) === "approved"
  );
}

/** The badge, in the review's own words: Approved, Published, Rejected, Shared. */
function labelsOf(
  action: Action | null,
  scope: "mine" | "organization",
  notWritten = false,
): Partial<Record<SettingsChangeState, string>> | undefined {
  switch (action) {
    case "approve":
      return scope === "organization"
        ? {
            running: "Publishing",
            // "Published" only once the skill is: the same words as the Automatic learning page.
            done: notWritten ? APPROVED_NOT_WRITTEN.row : "Published",
            refused: "Not published",
          }
        : { running: "Approving", done: "Approved", refused: "Not approved" };
    case "reject":
      return {
        running: "Rejecting",
        done: "Rejected",
        refused: "Not rejected",
      };
    case "approve_sharing":
      return { running: "Sharing", done: "Shared", refused: "Not shared" };
    case "decline_sharing":
      return {
        running: "Declining",
        done: "Declined",
        refused: "Not declined",
      };
    case "ask_to_share":
      return { running: "Asking", done: "Asked", refused: "Not asked" };
    case "learn_now":
      return { running: "Starting", done: "Started", refused: "Not started" };
    default:
      return undefined;
  }
}

/** Who approves the skills learned from people's recordings, as Admin, Automatic learning words it. */
export const WHO_APPROVES: Record<
  string,
  { title: string; description: string }
> = {
  admins: {
    title: "Admins",
    description:
      "A skill learned from a person's recordings waits for an admin.",
  },
  people: {
    title: "Each person, for their own Bots",
    description:
      "Each person approves the skills learned from their own recordings. Those skills reach only that person's Bots until an admin shares them.",
  },
};

/** The choice a setting was set to, in the words of the screen it is chosen on. */
function choiceOf(
  action: Action | null,
  status: string | null,
  value: unknown,
): { title: string; description: string } | null {
  const chosen = status ?? text(value);
  if (action === "set_sharing") {
    const choice = SHARING_CHOICES.find((one) => one.mode === chosen);
    return choice
      ? { title: choice.title, description: choice.description }
      : null;
  }
  if (action === "set_who_approves") return WHO_APPROVES[chosen] ?? null;
  return null;
}

/** A status pill for a skill whose state the action doesn't already say. */
const STATUS: Partial<Record<string, { label: string; tone: Tone }>> = {
  requested: { label: "Asked to share", tone: "caution" },
  open: { label: "Every Bot may use it", tone: "positive" },
  closed: { label: "Only your Bots", tone: "neutral" },
};

const MEDIA: Record<"proposal" | "learned_skill" | "sharing_request", Icon> = {
  proposal: IconSparkles,
  learned_skill: IconBook,
  sharing_request: IconShare,
};

/** Whose it is, under its name: the person whose recordings taught it, or who asked to share it. */
function personLine(subject: Subject): string | null {
  if (!subject.person) return null;
  return subject.kind === "sharing_request"
    ? `Asked by ${subject.person}`
    : `Learned from ${subject.person}'s recordings`;
}

/** The skill, the setting or the run the review was about, drawn as its screen draws it. */
function SubjectRow({
  subject,
  action,
  status,
  value,
}: {
  subject: Subject;
  action: Action | null;
  status: string | null;
  value: unknown;
}) {
  if (subject.kind === "setting") {
    const on =
      status === "on" ? true : status === "off" ? false : onOf(action, value);
    const choice = choiceOf(action, status, value);
    return (
      <CardRows>
        <Item data-subject="setting" size="sm">
          <ItemContent className="min-w-0">
            <ItemTitle className="line-clamp-2 w-auto">
              {subject.title}
            </ItemTitle>
            <ItemDescription className="line-clamp-none">
              {choice ? (
                <span className="flex items-start gap-1.5 text-foreground">
                  <IconCheck aria-hidden className="mt-0.5 size-4 shrink-0" />
                  <span>
                    <span className="font-medium">{choice.title}</span>
                    <span className="block text-muted-foreground">
                      {choice.description}
                    </span>
                  </span>
                </span>
              ) : (
                subject.description
              )}
            </ItemDescription>
          </ItemContent>
          {on !== null && !choice ? (
            <ItemActions>
              <SwitchLook on={on} />
            </ItemActions>
          ) : null}
        </Item>
      </CardRows>
    );
  }
  /*
   * A Learn now from before Learning learned on its own, drawn as it was asked for when a conversation
   * is read again. Nothing about a run in progress: there are no runs to follow now.
   */
  if (subject.kind === "run")
    return (
      <CardRows>
        <Item data-subject="run" size="sm">
          <ItemMedia variant="icon">
            <IconSparkles />
          </ItemMedia>
          <ItemContent className="min-w-0">
            <ItemTitle className="line-clamp-2 w-auto">
              {subject.title}
            </ItemTitle>
            {subject.description ? (
              <ItemDescription className="line-clamp-none">
                {subject.description}
              </ItemDescription>
            ) : null}
          </ItemContent>
        </Item>
      </CardRows>
    );
  const Media = MEDIA[subject.kind];
  const pill = status ? STATUS[status] : undefined;
  const whose = personLine(subject);
  return (
    <CardRows>
      <Item data-subject={subject.kind} size="sm">
        <ItemMedia variant="icon">
          <Media />
        </ItemMedia>
        <ItemContent className="min-w-0">
          <ItemTitle className="w-auto min-w-0">
            <span className="truncate">
              {skillTitle(subject.title, subject.description ?? "")}
            </span>
          </ItemTitle>
          {subject.description ? (
            <ItemDescription>{subject.description}</ItemDescription>
          ) : null}
          {whose ? (
            <p className="text-muted-foreground text-xs">{whose}</p>
          ) : null}
        </ItemContent>
        {pill ? (
          <ItemActions>
            <Badge tone={pill.tone}>{pill.label}</Badge>
          </ItemActions>
        ) : null}
      </Item>
    </CardRows>
  );
}

/** Does it reach every Bot in the organization? Then who it reaches is marked, never read past. */
function reachesEveryone(
  action: Action | null,
  scope: "mine" | "organization",
  status: string | null,
  value: unknown,
): boolean {
  if (action === "approve") return scope === "organization";
  if (action === "approve_sharing" || action === "open_skill") return true;
  if (action === "set_sharing") {
    const mode = status ?? text(value);
    return mode === "open" || mode === "choose";
  }
  return false;
}

/** What reaching every Bot means, said on the card whatever the server's words. */
function everyoneNote(action: Action | null, scope: string): string {
  if (action === "approve" && scope === "organization")
    return "Each of them uses it from its next conversation.";
  if (action === "set_sharing")
    return "Every Bot in your organization can draw on the skills you share.";
  return "Every Bot in your organization may use it.";
}

function ReviewBody({
  action,
  scope,
  subject,
  status,
  value,
  change,
  made,
  notWritten = false,
}: {
  action: Action | null;
  scope: "mine" | "organization";
  subject: Subject | null;
  status: string | null;
  value: unknown;
  change: unknown;
  made: boolean;
  /** The approval's skill isn't written yet (`approvedNotWritten`). */
  notWritten?: boolean;
}) {
  const view = changeViewOf(change);
  const wide = reachesEveryone(action, scope, status, value);
  /*
   * No note for an approval whose skill isn't written yet: no Bot uses anything until a skill is
   * published, so any sentence about using it would be untrue.
   */
  const reach = (
    <Reach
      affected={view?.affected.summary ? view.affected : null}
      made={made}
      wide={wide}
      {...(wide && !notWritten ? { note: everyoneNote(action, scope) } : {})}
    />
  );
  return (
    <div
      className="flex flex-col gap-3"
      data-skills-card="review_learned_skills"
    >
      {/* Reaching every Bot is said first, before the skill it is about. */}
      {wide ? reach : null}
      {subject ? (
        <SubjectRow
          action={action}
          status={status}
          subject={subject}
          value={value}
        />
      ) : view && view.changes.length > 0 ? (
        <ChangeRows changes={view.changes} icon={IconSparkles} />
      ) : null}
      {wide ? null : reach}
    </div>
  );
}

const scopeOf = (value: unknown): "mine" | "organization" =>
  value === "organization" ? "organization" : "mine";

export function ReviewLearnedSkillsCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const action = actionOf(output?.action) ?? actionOf(args.action);
  const scope = scopeOf(output?.scope ?? args.scope);
  const subject = subjectOf(output?.subject);
  const status = text(output?.status) || null;
  const view = changeViewOf(output);
  const link = state === "done" ? screenLinkOf(output?.screens) : undefined;
  const notWritten = state === "done" && approvedNotWritten(output);
  const labels = labelsOf(action, scope, notWritten);
  const shown = state === "done" && (subject || view);
  return (
    <SettingsChangeCard
      change={null}
      icon={IconSparkles}
      lead={
        shown ? (
          <div className="flex flex-col gap-3">
            {/* A setting's row already says it; the sentence is for a skill. */}
            {view?.summary && subject?.kind !== "setting" ? (
              <p className="text-sm">{view.summary}</p>
            ) : null}
            <ReviewBody
              action={action}
              change={output}
              made
              notWritten={notWritten}
              scope={scope}
              status={status}
              subject={subject}
              value={args.value}
            />
          </div>
        ) : undefined
      }
      state={state}
      title={reviewTitle(action, scope, args.value)}
      {...(labels ? { stateLabels: labels } : {})}
      {...(reason ? { reason } : {})}
      {...(link ? { link } : {})}
    />
  );
}

/**
 * What the approval card shows while it waits. The preview names the skill or the setting in its
 * `after` (or `before`) as the result does, where the server put it there; the change in a sentence
 * and who it reaches otherwise.
 */
export const ReviewLearnedSkillsApproval: SettingsApprovalBody = ({
  args,
  change,
}) => {
  const action = actionOf(args.action);
  const scope = scopeOf(args.scope);
  const record = change as unknown as Record<string, unknown>;
  const after = isObject(change.after) ? change.after : {};
  const before = isObject(change.before) ? change.before : {};
  const subject =
    subjectOf(record.subject) ??
    subjectOf(after.subject) ??
    subjectOf(before.subject);
  const status = text(after.status) || null;
  return (
    <div
      className="flex flex-col gap-3"
      data-skills-approval="review_learned_skills"
    >
      {/* The card's header says what it asks; the body starts with the change in a sentence. */}
      {change.summary ? <p className="text-sm">{change.summary}</p> : null}
      <ReviewBody
        action={action}
        change={change}
        made={false}
        scope={scope}
        status={status}
        subject={subject}
        value={args.value}
      />
    </div>
  );
};
