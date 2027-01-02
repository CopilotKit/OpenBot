import {
  EMPTY_WHAT_IF_ACTION,
  missingFrom,
  type WhatIfAction,
  type WhatIfLabels,
} from "@openbot/shared/what-if";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { z } from "zod";
import { useBotPickerKind } from "@/components/filters/choices";
import { IconSparkles } from "@/components/icons";
import {
  PageCard,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  ActionChips,
  type WhatIfPickers,
} from "@/components/what-if/action-chips";
import { ActionRows } from "@/components/what-if/action-rows";
import { WhatIfResultView } from "@/components/what-if/what-if-result";
import { useBotNames } from "@/lib/agents/bot-names";
import { useExampleBot } from "@/lib/agents/example-bot";
import { isComposing } from "@/lib/composing";
import {
  type Failure,
  failureOf,
  failureSaid,
  loadFailure,
} from "@/lib/load-failure";
import { useCurrentOrganizationId } from "@/lib/organizations/current";
import { organizationMembersNamedQueryOptions } from "@/lib/organizations/queries";
import { useRedesignDrawn } from "@/lib/redesign-drawn";
import { searchText } from "@/lib/search-text";
import {
  askWhatIf,
  checkWhatIf,
  type WhatIfChecked,
} from "@/lib/what-if/check";
import { handedOver, handedOverLabels } from "@/lib/what-if/handover";
import { type Known, knownFrom, merged, withKnown } from "@/lib/what-if/known";
import {
  whatIfVocabularyBotPagesQueryOptions,
  whatIfVocabularyBotQueryOptions,
  whatIfVocabularyQueryOptions,
} from "@/lib/what-if/queries";

/**
 * `from` names an action to start from: what "Try a change" on an Audit row's "Why did this happen?"
 * hands over (lib/what-if/handover.ts), so the admin can change one thing and check again. `action`
 * is the same as JSON in the address, as a link from before the hand-over, or from a tab that keeps
 * nothing, carries it.
 *
 * Both are read as the text they were in the address (`searchText`): the router reads every value as
 * JSON, and an all-digit handle, bare, arrived as a number and failed the page.
 */
export const Route = createFileRoute("/_authed/admin/what-if")({
  validateSearch: z.object({
    action: z.preprocess(searchText, z.string().optional()),
    from: z.preprocess(searchText, z.string().max(64).optional()),
  }),
  component: WhatIfPage,
});

/** The longest question the server takes. */
const QUESTION_LIMIT = 500;

/** An action handed over in the address, or none. Only the action's own fields are read. */
function actionFrom(raw: string | undefined): WhatIfAction | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<Record<string, unknown>>;
    const action = { ...EMPTY_WHAT_IF_ACTION };
    for (const key of Object.keys(action) as (keyof WhatIfAction)[])
      if (typeof parsed[key] === "string")
        (action as Record<string, string>)[key] = parsed[key] as string;
    return action;
  } catch {
    return null;
  }
}

/**
 * "What would happen if…": an admin asks what OpenBot would do with one action. The model only reads
 * the question as the action, shown as chips the admin can change; Check then asks every control in
 * the order OpenBot asks them, and says which one decides.
 *
 * Under What happened in Admin, beside Audit, whose rows answer the same question about the past.
 */
function WhatIfPage() {
  const search = Route.useSearch();
  const drawn = useRedesignDrawn();
  const vocabulary = useQuery(whatIfVocabularyQueryOptions());
  /*
   * The Bot and Runs as chips search the server a page at a time where this OpenBot pages them, and
   * the vocabulary then lists no Bots or people. The page keeps the ones it has met (picked, read from
   * a question, handed over from Audit, or named by a check), so it can name them and know the action
   * names something; the server's check still decides whether it does. An older OpenBot lists every
   * Bot and person in the vocabulary, as before.
   */
  const pickerKind = useBotPickerKind(
    true,
    whatIfVocabularyBotPagesQueryOptions,
  );
  const organization = useCurrentOrganizationId();
  const nameFor = useBotNames();
  // The example question names one of the admin's own Bots, never a fixed name.
  const exampleBot = useExampleBot();
  const [known, setKnown] = useState<Known>(() =>
    knownFrom(
      actionFrom(handedOver(search.from) ?? search.action),
      handedOverLabels(search.from),
    ),
  );
  const learn = (action: WhatIfAction, labels: WhatIfLabels) =>
    setKnown((now) => merged(now, knownFrom(action, labels)));
  const pickers: WhatIfPickers = {
    kind: pickerKind,
    organizationId: organization,
    onPickedBot: (bot) =>
      setKnown((now) => ({ ...now, bots: { ...now.bots, [bot.id]: bot } })),
    onPickedPerson: (person) =>
      setKnown((now) => ({
        ...now,
        people: { ...now.people, [person.id]: person },
      })),
  };
  const [text, setText] = useState("");
  const [asking, setAsking] = useState(false);
  const [askProblem, setAskProblem] = useState<Failure | null>(null);
  const [unclear, setUnclear] = useState<string | null>(null);
  /** The question the chips were read from, until the admin starts over. */
  const [asked, setAsked] = useState<string | null>(null);
  const [action, setActionState] = useState<WhatIfAction>(
    () =>
      actionFrom(handedOver(search.from) ?? search.action) ??
      EMPTY_WHAT_IF_ACTION,
  );
  const [checked, setChecked] = useState<WhatIfChecked | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkProblem, setCheckProblem] = useState<Failure | null>(null);
  const question = text.trim();

  const setAction = (next: WhatIfAction) => {
    setActionState(next);
    // The answer below is for the action as it was checked; a change makes it stale.
    setChecked(null);
    setCheckProblem(null);
  };

  const ask = async () => {
    if (!question || asking) return;
    setAskProblem(null);
    setUnclear(null);
    setAsking(true);
    try {
      const reading = await askWhatIf(question);
      if (reading.understood === "no") setUnclear(reading.unclear);
      else {
        setAsked(question);
        learn(reading.action, reading.labels);
        setAction(reading.action);
      }
    } catch (thrown) {
      setAskProblem(failureOf(thrown, "Couldn't ask. Try again."));
    } finally {
      setAsking(false);
    }
  };

  /*
   * The person an action names that the page hasn't met (handed over in a link without their name,
   * say), read by their id (readOrganizationMembers), so Runs as names them rather than "Someone".
   */
  const unmet =
    pickerKind === "paged" &&
    action.person &&
    !known.people[action.person]?.email
      ? action.person
      : undefined;
  const unmetRead = useQuery({
    ...organizationMembersNamedQueryOptions(
      organization ?? "",
      unmet ? [unmet] : [],
    ),
    enabled: unmet !== undefined && organization !== undefined,
  });
  // And the Bot, by its id, with whose it is.
  const unmetBot =
    pickerKind === "paged" && action.bot && !known.bots[action.bot]
      ? action.bot
      : undefined;
  const unmetBotRead = useQuery({
    ...whatIfVocabularyBotQueryOptions(unmetBot ?? ""),
    enabled: unmetBot !== undefined,
  });
  const metBot = unmetBotRead.data;
  const knownNow: Known = merged(known, {
    bots: metBot
      ? {
          [metBot.id]: {
            id: metBot.id,
            name: metBot.name,
            owner: metBot.owner?.id ?? null,
          },
        }
      : {},
    people: Object.fromEntries(
      [...(unmetRead.data ?? []), ...(metBot?.owner ? [metBot.owner] : [])].map(
        (person) => [
          person.id,
          { id: person.id, name: person.name, email: person.email },
        ],
      ),
    ),
  });
  const names = withKnown(
    vocabulary.data,
    action,
    knownNow,
    pickerKind,
    nameFor,
  );
  const missing = names
    ? missingFrom(action, names)
    : "Loading this OpenBot's Bots and connectors.";

  const check = async () => {
    if (missing || checking) return;
    setCheckProblem(null);
    setChecking(true);
    try {
      const answer = await checkWhatIf(action, asked ?? undefined);
      learn(answer.action, answer.labels);
      setChecked(answer);
    } catch (thrown) {
      setCheckProblem(failureOf(thrown, "Couldn't run the check. Try again."));
    } finally {
      setChecking(false);
    }
  };

  const checkButton = (
    <Button
      disabled={Boolean(missing) || checking}
      onClick={() => void check()}
      type="button"
    >
      {checking ? "Checking…" : "Check"}
    </Button>
  );
  const missingSaid =
    missing && names ? (
      <p className="mt-3 text-muted-foreground text-sm" data-what-if-missing>
        {missing}
      </p>
    ) : null;
  const checkFailed = checkProblem ? (
    <p className="mt-3 text-destructive text-sm" role="alert">
      {failureSaid(checkProblem)}
    </p>
  ) : null;
  const vocabularyFailed = vocabulary.isError ? (
    <p className="text-destructive text-sm" role="alert">
      {loadFailure(
        vocabulary.error,
        "Couldn't load this OpenBot's Bots and connectors. Try again in a moment.",
      )}
    </p>
  ) : null;

  return (
    <PageShell
      // The new design opens it from Approvals, and its Back goes there.
      backButton={drawn ? BACK_TO_APPROVALS : undefined}
      description={
        drawn
          ? "Check an action against the current settings. Nothing is sent or changed."
          : "Ask what OpenBot would do if a Bot took an action. Every control answers in the order OpenBot checks them, and you see which one decides."
      }
      title="What would happen"
    >
      <form
        className="flex flex-col gap-2"
        data-asking={asking ? "true" : undefined}
        onSubmit={(event) => {
          event.preventDefault();
          void ask();
        }}
      >
        <InputGroup>
          <InputGroupAddon>
            <IconSparkles />
          </InputGroupAddon>
          <InputGroupInput
            aria-label="Ask what would happen"
            maxLength={QUESTION_LIMIT}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              // A composing IME's Enter picks a word. It doesn't ask.
              if (event.key === "Enter" && isComposing(event))
                event.preventDefault();
            }}
            placeholder={`Could ${exampleBot?.name ?? "a Bot"} send email from Gmail when a routine runs it?`}
            value={text}
          />
          <InputGroupAddon align="inline-end">
            <InputGroupButton
              disabled={!question || asking}
              size="sm"
              type="submit"
              variant="default"
            >
              {asking ? "Reading…" : "Ask"}
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
        {askProblem ? (
          <p
            className="text-destructive text-sm"
            data-what-if-problem
            role="alert"
          >
            {failureSaid(askProblem)}
          </p>
        ) : unclear ? (
          <p className="text-warning text-sm" data-what-if-unclear>
            {unclear}
          </p>
        ) : null}
      </form>

      {drawn ? (
        /*
         * The new design: each part of the action a pick list (the design's what-if scene), then
         * Check. Checking stays a press, not each pick: every check is recorded on the trail.
         */
        <div data-what-if-action>
          {vocabularyFailed ?? (
            <ActionRows
              action={action}
              onChange={setAction}
              pickers={pickers}
              vocabulary={names}
            />
          )}
          {missingSaid}
          {checkFailed}
          <div className="mt-6">{checkButton}</div>
        </div>
      ) : (
        <PageSection
          description={
            asked
              ? "This is how OpenBot read your question. Change anything it got wrong, then check it."
              : "Ask a question above, or set the action yourself."
          }
          title="The action"
        >
          <PageCard className="mt-4" footer={checkButton}>
            {vocabularyFailed ?? (
              <ActionChips
                action={action}
                onChange={setAction}
                pickers={pickers}
                vocabulary={names}
              />
            )}
            {missingSaid}
            {checkFailed}
          </PageCard>
        </PageSection>
      )}

      {checked ? (
        <PageSection
          description={
            drawn
              ? undefined
              : "Each control, in the order OpenBot checks them."
          }
          // The new design heads the answer with who acts and as whom: "Sales · Sam Lee".
          title={drawn ? whoActs(checked) : "What happens"}
        >
          <WhatIfResultView result={checked.result} />
        </PageSection>
      ) : null}
    </PageShell>
  );
}

const BACK_TO_APPROVALS = {
  label: "Approvals",
  linkProps: { to: "/admin/approvals" as const },
};

/** The Bot a checked action names, and whose account or which team it runs as. */
function whoActs(checked: WhatIfChecked): string {
  const bot = checked.labels.bot ?? "The Bot";
  const runsAs =
    checked.labels.person ??
    (checked.labels.group ? `Anyone in ${checked.labels.group}` : undefined);
  return runsAs ? `${bot} · ${runsAs}` : bot;
}
