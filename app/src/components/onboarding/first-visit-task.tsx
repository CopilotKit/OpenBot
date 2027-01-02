import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import * as React from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { IconCircle, IconCircleCheck } from "@/components/icons";
import { FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { agentListQueryOptions } from "@/lib/agents/queries";
import { fallbackBot } from "@/lib/channels/start";
import { useListedBots } from "@/lib/chief-of-staff/coordinator";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { failureOf } from "@/lib/load-failure";
import { newId } from "@/lib/new-id";
import {
  currentOnboardingAttempt,
  ONBOARDING_VERSION,
} from "@/lib/onboarding/attempt";
import { firstTaskSuggestions } from "@/lib/onboarding/first-task";
import { asValue, trackOnboarding } from "@/lib/onboarding/telemetry";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import { connectionsQueryOptions } from "@/lib/plugins/queries";
import { Stage } from "./stage";
import {
  StepActions,
  StepBack,
  StepContinue,
  StepHeading,
  StepReveal,
} from "./step-content";
import type { StepProps } from "./step-props";

const FORM = "onboarding-first-task";
/** The design's longest message here. */
const MOST = 1400;

/**
 * START YOUR FIRST TASK, AS THE NEW DESIGN DRAWS IT: the first visit's last step, in its card
 * (`Stage`), as the design's "Start your first task" is. The heading and its lead, a row for each
 * suggested task (the Bot it goes to, in its saved finish, and the task), the message the picked row
 * fills in and the person can change, Back in the card's header and Start task in its footer.
 *
 * Inside the card, behind the same gate as every other step: the app's rails are never drawn behind
 * it, not even as placeholders. Start task finishes onboarding, then hands the words and the Bot the
 * picked row shows to home in router state (`useFirstTaskHandOff`), which sends them to exactly that
 * Bot and opens its main chat, as the design's setup does (`enter(b, main)`). Once: a second press while the first is on its way does nothing. A completion
 * that fails says so here and leaves everything usable.
 */
export function FirstVisitTaskStep({ back, finish }: StepProps) {
  const agents = useQuery(agentListQueryOptions());
  /*
   * The Bot each row shows and the task goes to: the default among the Bots the new design lists
   * (`useListedBots`), never the coordinator, and none until it is known which Bot that is, so the
   * step never shows one Bot and sends to another. Start task waits for it.
   */
  const bot = fallbackBot(useListedBots(agents.data));
  const connections = useQuery(connectionsQueryOptions());
  const deployment = useQuery(deploymentCapabilitiesQueryOptions());
  const navigate = useNavigate();

  const suggestions = firstTaskSuggestions({
    connected: (connections.data?.connections ?? [])
      .filter((row) => row.revoked !== true)
      .map((row) => row.serverId),
    botComputers: deployment.data?.botComputers !== false,
    generativeUi: deployment.data?.generativeUi !== false,
  });
  const offered = suggestions.map((task) => task.text);

  /*
   * The picked row and the message it fills in. The first row is picked, as the design's is, and a
   * list that changes under it (the connected apps answer and put their task first) picks the new
   * first row again, unless the person has already picked or written something.
   */
  const [picked, setPicked] = React.useState(0);
  const [task, setTask] = React.useState<string | null>(null);
  const message = task ?? offered[picked] ?? "";
  const field = React.useRef<HTMLTextAreaElement>(null);

  const [busy, setBusy] = React.useState(false);
  const going = React.useRef(false);
  const [error, setError] = React.useState<string | null>(null);
  const go = () => {
    const words = message.trim();
    if (words === "") {
      field.current?.setCustomValidity("Enter a message.");
      field.current?.reportValidity();
      return;
    }
    // Home runs it as it opens: the press is where the card is checked, as the message box does.
    if (going.current || !bot || stopIfNeedsCard()) return;
    const botId = bot.id;
    going.current = true;
    setBusy(true);
    setError(null);
    /*
     * Onboarding's analytics: a suggestion, named by our own words for it and its place in the
     * list, or something written, of which only how many words it had is sent.
     */
    const index = offered.indexOf(words);
    const typed = index < 0;
    const attempt = currentOnboardingAttempt();
    const runId = newId();
    void trackOnboarding("task", "sent", {
      runId,
      source: typed ? "typed" : "suggestion",
      suggestionsOffered: Math.min(offered.length, 10),
      ...(typed
        ? { wordCount: Math.min(words.split(/\s+/).length, 10_000) }
        : index < 10
          ? { suggestion: asValue(words), suggestionIndex: index }
          : {}),
    });
    finish(
      () =>
        void navigate({
          to: "/",
          state: {
            firstTask: words,
            // The Bot the picked row shows: home sends to exactly it.
            firstTaskBot: botId,
            firstTaskRun: {
              runId,
              onboardingAttemptId: attempt?.id,
              onboardingVersion: ONBOARDING_VERSION,
            },
          } as never,
        }),
    ).catch((thrown: unknown) => {
      going.current = false;
      setBusy(false);
      setError(
        failureOf(thrown, "Couldn't finish setting up. Try again.").message,
      );
    });
  };

  return (
    <Stage>
      <StepHeading
        lead="Choose an example or write your own request for the selected Bot."
        title="Start your first task"
      />
      <form
        className="contents"
        id={FORM}
        onSubmit={(event) => {
          event.preventDefault();
          go();
        }}
      >
        <StepReveal delay={0.12}>
          <div className="fv-choices" data-first-task-choices="">
            {offered.map((text, index) => {
              const chosen = task === null ? index === picked : task === text;
              return (
                <button
                  aria-pressed={chosen}
                  className="fv-choice"
                  data-first-task-choice=""
                  disabled={busy}
                  key={text}
                  onClick={() => {
                    setPicked(index);
                    setTask(text);
                    field.current?.setCustomValidity("");
                  }}
                  type="button"
                >
                  {bot ? (
                    <BotOrb
                      finish={bot.finish}
                      name={bot.name}
                      seed={bot.avatarSeed}
                      size={24}
                    />
                  ) : null}
                  <span className="fv-choice-text">
                    <b>{bot ? bot.name : text}</b>
                    {bot ? <small>{text}</small> : null}
                  </span>
                  {chosen ? (
                    <IconCircleCheck aria-hidden className="fv-choice-mark" />
                  ) : (
                    <IconCircle aria-hidden className="fv-choice-mark" />
                  )}
                </button>
              );
            })}
          </div>
          <FieldLabel htmlFor="first-task-message">Message</FieldLabel>
          <Textarea
            className="fv-message"
            disabled={busy}
            id="first-task-message"
            maxLength={MOST}
            onChange={(event) => {
              event.target.setCustomValidity("");
              setTask(event.target.value);
            }}
            ref={field}
            required
            rows={2}
            value={message}
          />
        </StepReveal>
        {error ? (
          <p className="fv-error" role="alert">
            {error}
          </p>
        ) : null}
        <StepActions>
          <StepContinue disabled={busy || !bot} form={FORM} type="submit">
            Start task
          </StepContinue>
          {back ? <StepBack disabled={busy} onClick={back} /> : null}
        </StepActions>
      </form>
    </Stage>
  );
}
