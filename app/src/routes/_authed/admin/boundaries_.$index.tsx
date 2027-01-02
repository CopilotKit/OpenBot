import {
  keepPreviousData,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import {
  DescribeRule,
  type WrittenRule,
} from "@/components/boundaries/describe-rule";
import { DryRunChanges } from "@/components/boundaries/dry-run-changes";
import { RulePreview } from "@/components/boundaries/rule-preview";
import { RuleReading } from "@/components/boundaries/rule-reading";
import { IconAlertTriangle, IconCircleCheck } from "@/components/icons";
import {
  PageCard,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import type { BoundaryRule } from "@/lib/api/generated/model";
import {
  forbidRules,
  needsRewrite,
  ruleAt,
  ruleChangeOf,
  ruleIs,
  ruleLabel,
  ruleOnItsOwn,
  ruleText,
  withoutRule,
} from "@/lib/boundaries/rules";
import { saveActionPolicyMutationOptions } from "@/lib/computers/mutations";
import { translatePolicyRule } from "@/lib/computers/policy-translate";
import {
  type ActionPolicy,
  actionPolicyQueryOptions,
  policyDryRunQueryOptions,
} from "@/lib/computers/queries";
import { type Failure, failureOf, failureSaid } from "@/lib/load-failure";
import { useDraft } from "@/lib/use-draft";
import { NotReadYet } from "@/lib/value-unknown";

/** How long the rule has to rest before it is replayed, as on Add rule. */
const PREVIEW_DELAY_MS = 400;

export const Route = createFileRoute("/_authed/admin/boundaries_/$index")({
  component: RulePage,
});

const BACK = {
  label: "Boundaries",
  linkProps: { to: "/admin/boundaries" as const },
};

/**
 * One rule: what it says in words, what it is made of, and what it has stopped lately.
 *
 * Addressed by the rule's id. A position in the list is still read, for a link made before rules had
 * one. An address that no longer names a rule, because it was removed elsewhere, says so rather than
 * showing a neighbour.
 */
function RulePage() {
  const { index } = Route.useParams();
  const stored = useQuery(actionPolicyQueryOptions());
  const policy = stored.data;
  const rule = policy ? ruleAt(policy, index) : undefined;

  if (!policy) {
    return (
      <PageShell backButton={BACK} title="Rule">
        {stored.error ? (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(stored.error)}
          </p>
        ) : null}
      </PageShell>
    );
  }
  if (rule === undefined) {
    return (
      <PageShell backButton={BACK} title="Rule">
        <p className="text-muted-foreground text-sm">
          This rule isn't in place anymore. It may have been removed.
        </p>
      </PageShell>
    );
  }
  /*
   * Keyed by the address, not by the rule's text: another admin's change to this rule, read while
   * someone types here, must not start the editor afresh and lose what they typed. The editor keeps
   * what was typed and follows the saved rule only where nothing was (`useDraft`).
   */
  return <RuleDetail key={index} policy={policy} rule={rule} />;
}

function RuleDetail({
  policy,
  rule,
}: {
  policy: ActionPolicy;
  rule: BoundaryRule;
}) {
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const savePolicy = useMutation(saveActionPolicyMutationOptions(queryClient));
  const [removing, setRemoving] = useState(false);
  const label = ruleLabel(rule);
  const rewrite = needsRewrite(rule);
  // The English is the first thing in the rule's card, so it isn't said under the title as well.
  const description =
    label.description && label.description !== rule.english
      ? label.description
      : undefined;

  /*
   * What this rule has stopped, read as the difference it makes: the policy without it, replayed
   * over recent actions, would have allowed exactly the ones it stopped. A Bot's computer actions
   * and its app calls alike, so a rule about an app shows the calls it stopped.
   */
  const reach = useQuery(policyDryRunQueryOptions(withoutRule(policy, rule)));

  // This rule alone, by its id: every other rule stays as it is in force.
  const remove = () =>
    savePolicy.mutate(
      { kind: "remove", ruleId: rule.id },
      { onSuccess: () => void navigate({ to: "/admin/boundaries" }) },
    );

  return (
    <PageShell backButton={BACK} description={description} title={label.name}>
      {policy.mode === "dry-run" ? (
        <p className="text-warning text-sm">
          Trial mode is on, so this rule records matching actions without
          stopping them.
        </p>
      ) : null}

      {/*
       * A rule OpenBot couldn't move to Cedar is this screen's whole point until it is rewritten, so
       * the section that rewrites it takes the rule's place, under a title that says so.
       */}
      <PageSection
        description={
          rewrite
            ? "This rule uses the old rule language. OpenBot couldn't move it with the same result, so it still applies as written."
            : rule.cedar !== null
              ? "Written in Cedar. It is checked before every action a Bot takes."
              : "It is checked before every action a Bot takes."
        }
        title={rewrite ? "Rewrite this rule" : "Rule"}
      >
        <RuleEditor policy={policy} rule={rule} />
      </PageSection>

      <PageSection title="Recently stopped">
        {reach.isPending ? (
          <NotReadYet
            className="mt-4"
            loading="Loading what it stopped"
            read={reach}
            rows={2}
            said="Couldn't load what it stopped. Try again in a moment."
          />
        ) : reach.error ? (
          <p className="mt-4 text-muted-foreground text-sm">
            {failureSaid(reach.error)}
          </p>
        ) : reach.data.scanned === 0 ? (
          <p className="mt-4 text-muted-foreground text-sm">
            No recorded actions yet. What this rule stops will show here once
            Bots have acted.
          </p>
        ) : (
          <>
            <p className="mt-4 text-muted-foreground text-sm">
              {reach.data.wouldAllow === 0
                ? `It stopped none of the last ${reach.data.scanned} recorded actions.`
                : `It stopped ${reach.data.wouldAllow} of the last ${reach.data.scanned} recorded actions.`}
            </p>
            <DryRunChanges
              changes={reach.data.changes.filter(
                (change) => change.would === "allowed",
              )}
              total={reach.data.wouldAllow}
              verdict="Stopped"
            />
          </>
        )}
      </PageSection>

      <PageSection
        description="Bots can do this again from their next action."
        title="Remove"
      >
        <Button
          className="mt-4"
          onClick={() => setRemoving(true)}
          variant="destructive"
        >
          Remove rule
        </Button>
      </PageSection>

      <Dialog onOpenChange={setRemoving} open={removing}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove “{label.name}”?</DialogTitle>
            <DialogDescription>
              Every Bot can do this again from its next action.
            </DialogDescription>
          </DialogHeader>
          {savePolicy.error ? (
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(savePolicy.error)}
            </p>
          ) : null}
          <DialogFooter>
            <Button
              onClick={() => setRemoving(false)}
              size="sm"
              variant="ghost"
            >
              Cancel
            </Button>
            <Button
              disabled={savePolicy.isPending}
              onClick={remove}
              size="sm"
              variant="destructive"
            >
              {savePolicy.isPending ? "Removing…" : "Remove"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}

/** A count of actions in the reader's own figures: "1,204". */
function count(value: number): string {
  return value.toLocaleString();
}

/**
 * How the rule came to Cedar, under its words: moved and checked, or why the new version wasn't
 * taken. Nothing for a rule written in Cedar from the start.
 */
function ConversionLine({ rule }: { rule: BoundaryRule }) {
  const conversion = rule.conversion;
  if (!conversion) return null;
  if (rule.cedar !== null && conversion.status === "converted")
    return (
      <p className="flex gap-1.5 text-sm">
        <IconCircleCheck className="mt-0.5 size-4 shrink-0 text-success" />
        <span>
          Moved from the old rule language and checked. It decided all{" "}
          {count(conversion.checked)} test actions as before.
        </span>
      </p>
    );
  if (needsRewrite(rule) && conversion.mismatches > 0)
    return (
      <p className="flex gap-1.5 text-sm text-warning">
        <IconAlertTriangle className="mt-0.5 size-4 shrink-0" />
        <span>
          The new version OpenBot wrote decided {count(conversion.mismatches)}{" "}
          of {count(conversion.checked)} test actions differently.
        </span>
      </p>
    );
  return null;
}

/**
 * The rule, read in its English first and then as it is written, editable, rewritten from a
 * description, and saved only by Save rule.
 *
 * A rule still in the old rule language is rewritten from its own English with one press: the
 * deployment's model writes it in Cedar, it lands in the field like any edit, and it is replayed on
 * its own as it rests, as Add rule replays a new one, so what the new version would have stopped
 * sits right above what the rule in force has stopped. Saved, it takes the old rule's place, id and
 * name.
 */
function RuleEditor({
  policy,
  rule,
}: {
  policy: ActionPolicy;
  rule: BoundaryRule;
}) {
  const queryClient = useQueryClient();
  const savePolicy = useMutation(saveActionPolicyMutationOptions(queryClient));
  const current = ruleText(rule);
  /*
   * What is typed over the rule as saved. Untouched, it follows the rule when another admin changes
   * it; typed in, it keeps what was typed (lib/use-draft.ts).
   */
  const text = useDraft({ text: current });
  const draft = text.values.text;
  const setDraft = (next: string) => text.set("text", next);
  const [written, setWritten] = useState<WrittenRule | null>(null);
  const [rewriting, setRewriting] = useState(false);
  // The error itself, not its words, so a hold is drawn calmly (lib/load-failure.tsx).
  const [problem, setProblem] = useState<Failure | null>(null);
  const rewrite = needsRewrite(rule);

  const trimmed = draft.trim();
  const changed = trimmed !== current.trim();
  const others = forbidRules(policy).filter((one) => one !== rule);
  const duplicate = changed && others.some((one) => ruleIs(one, trimmed));
  // The model's rule, unedited, that the compiler refused: its error is already under the rule.
  const broken = Boolean(
    written && !written.compile.ok && written.rule.trim() === trimmed,
  );
  const ready = changed && Boolean(trimmed) && !duplicate && !broken;

  const [settled, setSettled] = useState(current.trim());
  useEffect(() => {
    const timer = setTimeout(() => setSettled(trimmed), PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [trimmed]);
  const candidate =
    settled &&
    settled !== current.trim() &&
    !others.some((one) => ruleIs(one, settled)) &&
    !broken
      ? ruleOnItsOwn(policy.mode, settled)
      : null;
  const preview = useQuery({
    ...policyDryRunQueryOptions(candidate ?? { mode: "enforce", rules: [] }),
    enabled: candidate !== null,
    placeholderData: keepPreviousData,
  });

  /* The model's rule goes into the rule field, where the preview picks it up as it would any edit. */
  const takeWritten = (next: WrittenRule) => {
    setWritten(next);
    setDraft(next.rule);
  };

  /** One press: the rule's own English to the model, in Cedar, into the field. */
  const rewriteFromEnglish = async () => {
    if (!rule.english || rewriting) return;
    setProblem(null);
    setRewriting(true);
    try {
      const translation = await translatePolicyRule(rule.english);
      // Read as granting permission, it can't stand in for a rule that stops something.
      if (translation.effect === "allow")
        setProblem({
          message:
            "OpenBot read these words as something Bots may do, so it couldn't rewrite the rule from them. Change the rule below yourself.",
        });
      else takeWritten({ ...translation, text: rule.english });
    } catch (thrown) {
      setProblem(failureOf(thrown, "Couldn't do that. Try again."));
    } finally {
      setRewriting(false);
    }
  };

  const reset = () => {
    text.discard();
    setWritten(null);
    setProblem(null);
  };

  const save = () => {
    if (!ready) return;
    setProblem(null);
    // The sentence the new text was written from, while it is still what was written.
    const english =
      written && written.rule.trim() === trimmed ? written.text : null;
    // This rule's new text alone, by its id: its place, and every other rule, stay as in force.
    savePolicy.mutate(
      {
        kind: "change",
        ruleId: rule.id,
        change: {
          ...ruleChangeOf(rule, trimmed, english),
          ...(english
            ? { authoring: { source: "english", text: english } }
            : {}),
        },
      },
      {
        onError: (thrown: Error) => setProblem(thrown),
        onSuccess: () => setWritten(null),
      },
    );
  };

  return (
    <form
      className="mt-4"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <PageCard
        footer={
          changed ? (
            <>
              <Button onClick={reset} type="button" variant="outline">
                Cancel
              </Button>
              <Button disabled={!ready || savePolicy.isPending} type="submit">
                {savePolicy.isPending ? "Saving…" : "Save rule"}
              </Button>
            </>
          ) : undefined
        }
      >
        <FieldGroup>
          {rule.english ? (
            <Field>
              <FieldLabel>In words</FieldLabel>
              <p className="text-sm">{rule.english}</p>
              {rule.englishFrom === "reading" ? (
                <FieldDescription>
                  OpenBot's reading of the rule.
                </FieldDescription>
              ) : null}
              <ConversionLine rule={rule} />
              {rewrite ? (
                <div>
                  <Button
                    disabled={rewriting}
                    onClick={() => void rewriteFromEnglish()}
                    size="sm"
                    type="button"
                    // Once written, Save rule is the step left, and the one filled button.
                    variant={written ? "outline" : "default"}
                  >
                    {rewriting ? "Rewriting…" : "Rewrite it"}
                  </Button>
                </div>
              ) : null}
            </Field>
          ) : (
            <ConversionLine rule={rule} />
          )}
          {/* With its English to rewrite from, the one press above is the way; a description is not asked for twice. */}
          {rewrite && rule.english ? null : (
            <DescribeRule onWritten={takeWritten} />
          )}
          <Field>
            <FieldLabel htmlFor="rule-expression">Rule</FieldLabel>
            <Textarea
              autoCapitalize="off"
              autoCorrect="off"
              className="min-h-20 font-mono text-xs"
              id="rule-expression"
              onChange={(event) => setDraft(event.target.value)}
              spellCheck={false}
              value={draft}
            />
            {duplicate ? (
              <p className="text-destructive text-sm">
                This rule is already in place.
              </p>
            ) : null}
            {written ? <RuleReading rule={draft} written={written} /> : null}
          </Field>
          {changed && candidate && !duplicate ? (
            <RulePreview preview={preview} />
          ) : null}
        </FieldGroup>

        {/* A save refused for the reason the preview already gives says nothing twice. */}
        {problem && problem.message !== preview.error?.message ? (
          <p className="mt-5 text-destructive text-sm" role="alert">
            {failureSaid(problem)}
          </p>
        ) : null}
      </PageCard>
    </form>
  );
}
