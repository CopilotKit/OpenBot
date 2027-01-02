import { Link } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { Badge, GalleryFrame } from "@/components/gallery/frame";
import { Button } from "@/components/ui/button";
import { NOT_ANSWERED, unansweredLine } from "@/lib/copilot/unanswered";
import { useSettledAnswer } from "@/lib/copilot/use-send-answer";
import { useListWords } from "@/lib/inbox/design-words";
import { type Failure, failureOf, failureSaid } from "@/lib/load-failure";
import type { SkillFormValues } from "@/lib/skills/form";
import {
  checkProposal,
  isSkillCardAnswer,
  type ProposedSkill,
  skillCardAnswer,
  wasSaved,
} from "@/lib/skills/proposal";

/**
 * The skill a Bot has written, put in front of the person before it is saved.
 *
 * WHY THERE IS A CARD AT ALL, when a skill adds no capability and anybody signed in may write one.
 * Two reasons, and neither is about permission. The first is authorship: this is a named thing that
 * will appear in everybody's `/` menu with somebody's name on it, and a person should read the
 * instruction their Bot drafted before it starts running on their behalf. The second is the slug:
 * saving is how an edit is spelled, so an unattended save can replace a skill somebody is using.
 *
 * So the whole tool is this card. There is no handler behind it — the run suspends here, and nothing
 * is written until a button is pressed.
 */

export type ProposedSkillCardProps = {
  /** Partial while the model is still streaming the arguments. */
  args: Partial<ProposedSkill>;
  /**
   * What this slug already names here, when it names something.
   *
   * Drives the wording rather than the outcome — "Replace" instead of "Create", and whose it is.
   * The server decides whether the replacement is allowed and says so in its own words.
   */
  replaces?: { title: string; ownership: string };
  /** Answering resumes the Bot. Absent while streaming, and once this card has been answered. */
  respond?: (result: unknown) => Promise<void>;
  /** The recorded answer, once there is one. Completed cards show it instead of controls. */
  result?: string;
  save: (values: SkillFormValues) => Promise<void>;
  /**
   * The personal edition, where a saved skill is on every Bot already (the server grants it), so
   * there is no "Put it on a Bot" step to point at.
   */
  personal?: boolean;
};

export function ProposedSkillCard({
  args,
  replaces,
  respond,
  result,
  save,
  personal = false,
}: ProposedSkillCardProps) {
  const [sending, setSending] = useState<"save" | "decline" | null>(null);
  /**
   * A refusal from the server, kept on the card rather than answered with.
   *
   * The run stays suspended, because the two things worth doing next both need it to be — pressing
   * Create again after connecting the connector the refusal named, or declining. Answering the tool
   * with the error would end the turn and leave the person re-typing their request.
   */
  const [refusal, setRefusal] = useState<Failure | null>(null);

  const { answered, over, settle } = useSettledAnswer(
    result,
    isSkillCardAnswer,
  );
  const listWords = useListWords();

  if (answered !== null) {
    return (
      <GalleryFrame
        action={<Badge tone="neutral">Done</Badge>}
        title={titleFor(args.slug, replaces)}
      >
        <p className="text-sm">{answered}</p>
        {args.slug && wasSaved(answered) && !personal ? (
          <PutItOnABot slug={args.slug} />
        ) : null}
      </GalleryFrame>
    );
  }

  // Over with a result that isn't the person's answer: nobody answered it (`unanswered.ts`).
  if (over) {
    return (
      <GalleryFrame
        action={<Badge tone="neutral">{NOT_ANSWERED}</Badge>}
        title={titleFor(args.slug, replaces)}
      >
        <p className="text-muted-foreground text-sm">{unansweredLine()}</p>
      </GalleryFrame>
    );
  }

  if (!respond) {
    return (
      <GalleryFrame title={titleFor(args.slug, replaces)}>
        <p className="text-sm text-muted-foreground">Writing the skill…</p>
      </GalleryFrame>
    );
  }

  const checked = checkProposal(args);
  if (!checked.ok) {
    return <Unwritable problems={checked.problems} respond={respond} />;
  }
  const values = checked.values;

  const create = async () => {
    setSending("save");
    setRefusal(null);
    try {
      await save(values);
    } catch (cause) {
      // Left on the card with the buttons still live. See `refusal` above.
      setSending(null);
      setRefusal(failureOf(cause, "Couldn't save the skill."));
      return;
    }
    await settle(respond, skillCardAnswer.saved(values.slug));
  };

  const decline = async () => {
    setSending("decline");
    await settle(respond, skillCardAnswer.declined());
  };

  return (
    <GalleryFrame
      action={<Badge tone="caution">{listWords.waiting}</Badge>}
      caption={
        replaces
          ? `This replaces ${replaces.title}, which is ${replaces.ownership}.`
          : "Nothing is saved until you say so."
      }
      title={titleFor(values.slug, replaces)}
    >
      <dl className="grid grid-cols-[minmax(0,7rem)_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt className="truncate text-muted-foreground">Command</dt>
        <dd className="min-w-0 break-words font-mono">/{values.slug}</dd>
        <dt className="truncate text-muted-foreground">Title</dt>
        <dd className="min-w-0 break-words">{values.title}</dd>
        {values.summary ? (
          <>
            <dt className="truncate text-muted-foreground">One-liner</dt>
            <dd className="min-w-0 break-words">{values.summary}</dd>
          </>
        ) : null}
        {values.tools.length > 0 ? (
          <>
            <dt className="truncate text-muted-foreground">Needs</dt>
            <dd className="min-w-0 break-words font-mono text-xs">
              {values.tools.join(", ")}
            </dd>
          </>
        ) : null}
      </dl>

      <p className="mt-3 text-muted-foreground text-xs">Instructions</p>
      {/* Scrolled rather than clamped: this is the part worth reading before agreeing to it. */}
      <p className="mt-1 max-h-56 overflow-y-auto whitespace-pre-wrap rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
        {values.instructions}
      </p>

      {values.tools.length > 0 ? (
        <p className="mt-2 text-muted-foreground text-xs">
          Naming a tool doesn't give access. A Bot can only use these if it
          already has them.
        </p>
      ) : null}

      {refusal ? (
        <p className="mt-3 text-destructive text-sm" role="alert">
          {failureSaid(refusal)}
        </p>
      ) : null}

      <div className="mt-4 flex justify-end gap-2">
        <Button
          disabled={Boolean(sending)}
          onClick={() => void decline()}
          size="sm"
          variant="outline"
        >
          {sending === "decline" ? "…" : "Don't save"}
        </Button>
        <Button
          disabled={Boolean(sending)}
          onClick={() => void create()}
          size="sm"
        >
          {sending === "save"
            ? "Saving…"
            : replaces
              ? "Replace it"
              : "Create it"}
        </Button>
      </div>
    </GalleryFrame>
  );
}

function titleFor(
  slug: string | undefined,
  replaces: { title: string } | undefined,
): string {
  const name = slug ? `/${slug}` : "a new skill";
  return replaces ? `Replace ${name}` : `Create ${name}`;
}

/** Where the remaining step happens. A skill on no Bot is inert, and saying so beats implying done. */
function PutItOnABot({ slug }: { slug: string }) {
  return (
    <Link
      className="mt-2 inline-block text-sm underline underline-offset-4"
      params={{ slug }}
      to="/skills/$slug"
    >
      Put it on a Bot
    </Link>
  );
}

/**
 * A proposal that cannot be saved as written.
 *
 * Answered rather than shown as a question, because there is nothing for the person to decide: the
 * fields are wrong in a way the model can fix, and the problems name their field so it can. The card
 * still appears, so the transcript does not have a silent gap where a skill was nearly written.
 */
function Unwritable({
  problems,
  respond,
}: {
  problems: string[];
  respond: (result: unknown) => Promise<void>;
}) {
  /**
   * Answered once, guarded by a ref rather than by the dependency list.
   *
   * `problems` is rebuilt from the arguments on every render and the grant queries behind this card
   * poll, so a value-equal array arrives as a new identity every few seconds. Left to the deps, this
   * would answer the same tool call again on each of them.
   */
  const answered = useRef(false);
  useEffect(() => {
    if (answered.current) return;
    answered.current = true;
    void answer(respond, skillCardAnswer.unwritable(problems));
  }, [problems, respond]);

  return (
    <GalleryFrame
      action={<Badge tone="negative">Not saved</Badge>}
      title="Skill"
    >
      <p className="text-sm">
        The Bot's draft wasn't a valid skill. Nothing was saved, and the Bot
        knows what to fix.
      </p>
    </GalleryFrame>
  );
}

/** Resuming a run that is no longer there is not a failure worth reporting: nothing is left to answer. */
function answer(
  respond: (result: unknown) => Promise<void>,
  sentence: string,
): Promise<void> {
  return respond(sentence).catch(() => {});
}
