import { WorkButton } from "@/components/licence/work-button";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ComponentType, useEffect, useState } from "react";
import {
  IconAdjustmentsHorizontal,
  IconAlertTriangle,
  IconBan,
  IconCircleCheck,
  IconCreditCard,
  IconExternalLink,
  IconKey,
  IconLogin2,
  IconPlugConnectedX,
  IconPlugOff,
  IconWorldOff,
  IconX,
  IconZoomQuestion,
} from "@/components/icons";
import {
  Alert,
  AlertAction,
  AlertDescription,
  AlertTitle,
} from "@/components/ui/alert";
import { Button, buttonVariants } from "@/components/ui/button";
import { useConnectAiFix } from "@/lib/ai-connection/can-connect";
import { CHECKED_AGAIN } from "@/lib/ai-connection/checked-again";
import {
  type CheckVariables,
  checkAiConnectionMutationOptions,
} from "@/lib/ai-connection/mutations";
import {
  PROVIDERS_ADDRESS,
  providerAddress,
  providerChangeAddress,
} from "@/lib/ai-connection/paths";
import {
  CHOOSE_ANOTHER_MODEL,
  problemTitle,
} from "@/lib/ai-connection/problem-words";
import {
  billingPage,
  GOOGLE_SIGN_IN_ENDED,
  PROVIDER_RETIRED,
} from "@/lib/ai-connection/providers";
import {
  connectionSaysItBetter,
  refusalOf,
  SAID_BY_OPENBOT,
} from "@/lib/ai-connection/refusal-of";
import type { AiConnectionProblem } from "@/lib/api/generated/model";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import type { AskAgain } from "@/lib/channels/ask-again";
import { failureSaid } from "@/lib/load-failure";
import { connectionOf } from "@/lib/models/connections";
import {
  type CatalogueConnection,
  conversationModelQueryOptions,
  modelCatalogueQueryOptions,
} from "@/lib/models/queries";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import { type Resend, useSendAsPerson } from "./send-as-person";
import { useStoppedRow, useTakeStoppedRow } from "./stopped-row";

/** Open the composer's model picker by pressing its trigger: one conversation is open at a time. */
export function openComposerModelPicker(): void {
  document
    .querySelector<HTMLButtonElement>('[data-slot="composer-model"]')
    ?.click();
}

/**
 * Where a connection is fixed: its own page in Settings → AI providers. `owner` says whose list it is
 * in: on OpenBot Cloud a person's own and the organization's may share an id.
 */
export function reconnectPath(connectionId: string, owner?: string): string {
  return providerAddress(connectionId, owner);
}

/** Where a default is chosen: Settings → AI providers, which says when there is none. */
export function chooseDefaultPath(): string {
  return PROVIDERS_ADDRESS;
}

/**
 * The turns this card was drawn for, by the message each was for. Fixing a key or signing in again
 * happens on another page, and back in the conversation the server no longer says anything is
 * stopped: this is how the card knows the turn above it is the one that was, and offers to send it.
 */
const stoppedTurns = new Set<string>();

/** The way on a card offers: a page in OpenBot, or the provider's own page in a new tab. */
type Fix = { label: string; href: string; external?: boolean };

/** What the card draws for one problem, with its title (`problemTitle`): its icon and what fixes it. */
type Drawn = {
  icon: ComponentType;
  /** Null where nothing here can fix it (a member on the organization's AI), or nothing does. */
  fix: Fix | null;
  /** Whether the composer's model picker is a way on: never with no AI connected at all. */
  otherModel: boolean;
};

/**
 * Each problem's card, by its code. The words of the sentence are never matched: the server's
 * `detail` says what happened in the provider's terms and is drawn as it comes. A code this app
 * doesn't know yet (the list grows, api/README.md "Enums that grow") draws as a stopped connection,
 * with Reconnect to its page.
 */
function drawn(
  problem: AiConnectionProblem,
  connection: string | null,
  listed: CatalogueConnection | undefined,
  owner: string | undefined,
  canFix: boolean,
  connectFix: Fix | null,
): Drawn {
  const page = connection ? reconnectPath(connection, owner) : null;
  const fixAt = (label: string, href: string | null): Fix | null =>
    canFix && href ? { label, href } : null;
  switch (problem.code) {
    case "out-of-credit": {
      // A key or an address is billed by the provider's own account; a plan's limit is not.
      const billed =
        listed?.login === "api-key" || listed?.login === "endpoint"
          ? billingPage(listed.provider)
          : null;
      return {
        icon: IconCreditCard,
        fix:
          canFix && billed
            ? { label: "Add credit", href: billed, external: true }
            : fixAt("Add credit", page),
        otherModel: true,
      };
    }
    case "key-refused":
      return {
        icon: IconKey,
        fix: fixAt("Fix your key", page),
        otherModel: true,
      };
    case "no-key":
      return {
        icon: IconKey,
        fix: fixAt("Fix your key", page),
        otherModel: true,
      };
    case "model-not-found":
    case "refuses-runs":
    case "limit-too-small": {
      /*
       * Another model fixes it, and one press says so. Whoever can fix the connection chooses it
       * there, which starts its routines again too; anybody else picks one for this conversation.
       */
      const fix = fixAt(
        CHOOSE_ANOTHER_MODEL,
        connection ? providerChangeAddress(connection, owner) : null,
      );
      return {
        icon:
          problem.code === "model-not-found"
            ? IconZoomQuestion
            : problem.code === "refuses-runs"
              ? IconBan
              : IconAlertTriangle,
        fix,
        otherModel: fix === null,
      };
    }
    case "not-connected":
      return {
        icon: IconPlugOff,
        /*
         * Anybody who can connect one: their own on OpenBot Cloud, an admin's for everyone in
         * Settings, or, on a company's own OpenBot, an admin's model key in the Vault
         * (`useConnectAiFix`).
         */
        fix: connectFix,
        otherModel: false,
      };
    case "sign-in-ended":
      return {
        icon: IconLogin2,
        fix: fixAt("Sign in again", page),
        otherModel: true,
      };
    case "no-default":
      return {
        icon: IconAdjustmentsHorizontal,
        fix: fixAt("Choose a default", chooseDefaultPath()),
        otherModel: true,
      };
    case "sign-in-retired":
      // A Google sign-in OpenBot no longer offers: the way on opens Google Gemini's API key directly.
      return {
        icon: IconKey,
        fix: fixAt(
          GOOGLE_SIGN_IN_ENDED.action,
          connection ? providerChangeAddress(connection, owner) : null,
        ),
        otherModel: true,
      };
    case "provider-retired":
      // Nothing reconnects it. Its page is where it is removed and another AI connected.
      return {
        icon: IconPlugConnectedX,
        fix: fixAt(PROVIDER_RETIRED.remove, page),
        otherModel: true,
      };
    case "unreachable":
      return {
        icon: IconWorldOff,
        fix: fixAt("Reconnect", page),
        otherModel: true,
      };
    default:
      return {
        icon: IconAlertTriangle,
        fix: fixAt("Reconnect", page ?? chooseDefaultPath()),
        otherModel: true,
      };
  }
}

/**
 * The card a conversation draws when its AI connection can't serve a run: under the refused turn, in
 * the place of the refusal's own row (stopped-row.tsx), with an icon, a short title, the server's
 * sentence and one press that names the fix and goes there. Generative UI of the app's own: shadcn's
 * Alert in `warning` (something waits on the person), its icon on the status tile, its buttons the
 * app's, stacked for the chat's narrow column.
 *
 * DRIVEN BY THE SERVER'S STATE, NEVER BY THE REFUSAL'S WORDS. Mounted once a turn ended without an
 * answer, it reads the conversation's model choice again (refused runs change nothing else to read)
 * and draws only when the server says the connection the next run would use can't run (`stopped`).
 * So the same card is drawn after a reload, for a refused turn kept by the server, as live. The
 * sentence varies by provider and is drawn as it comes. An OpenBot older than several connections
 * sends no `stopped`, which draws nothing here.
 *
 * WHO GETS THE FIX. The person themselves for their own connection, an admin for the organization's.
 * A member reading the organization's gets no fix (its sentence already says to ask an admin), but
 * may still Check again: any member may check an organization's connection.
 *
 * SAID ONCE. The run that met the trouble first ends in a sentence of its own, with the provider's
 * words. The card takes that row's place when the server says both are the same trouble
 * (refusal-of.ts), and says the row's line. Cursor's own-key failure is one notice the same way: a
 * title, a line and the provider's message.
 *
 * CHECK AGAIN, for the marks a provider's own answer or silence made (`CHECKED_AGAIN`): one real
 * model call with the connection's key (checkAiConnection, or checkPersonalAiConnection for a
 * person's own). Checking says so on its button; still broken draws
 * the new sentence, which may differ, under the new problem's title; working again says so and reads
 * the conversation's model choice and refused turns again. Leading assistants never retry these by
 * themselves and say what to fix: Claude Code's "Credit balance too low · Add funds" and "Invalid API
 * key · Fix external API key" (code.claude.com/docs/en/errors).
 *
 * ONE PRESS TO GO ON, once it works: Send again for a message that was refused before it ran, or
 * Continue for a turn that had already done something (`again`, lib/channels/ask-again.ts). It goes as
 * a typed message does, once, so the task runs once and nothing it did is done twice. ChatGPT's failed
 * answer offers Regenerate, and Claude Code goes on with the interrupted turn once a limit resets
 * (help.openai.com/articles/7996703, code.claude.com/docs/en/errors). Offered too when the fix was made
 * on another page, where nobody pressed Check again.
 *
 * `onlyWhenSaid`: for a Bot that doesn't run on a model picked here (an agent connected over
 * AG-UI): draw only when the run ended in the server's very sentence, which the gateway refuses such
 * a Bot's model calls with, or for a reason only OpenBot's gateway gives (`SAID_BY_OPENBOT`). Plain
 * AG-UI: the run's own error, nothing of the Bot's own.
 *
 * Named query client, as everything drawn inside a conversation.
 */
export function StoppedConnectionNotice({
  channelId,
  onChooseModel,
  said = [],
  onlyWhenSaid = false,
  again,
}: {
  channelId: string;
  /** What one press sends once the connection works. Absent where the words are the person's to send. */
  again?: AskAgain & { resend?: Resend };
  /** Open the composer's model picker. Absent where the Bot takes no model pick. */
  onChooseModel?: () => void;
  /**
   * What the conversation already says above the card (the refusals and the stopped turn). The card
   * says the sentence itself, in the place of the row that said it where there is one.
   */
  said?: readonly string[];
  /** Draw only when `said` holds the server's sentence (a connected Bot's run ended in it). */
  onlyWhenSaid?: boolean;
}) {
  const choice = useQuery(
    { ...conversationModelQueryOptions(channelId), refetchOnMount: "always" },
    queryClient,
  ).data;
  const stopped = choice?.stopped ?? null;
  const check = useMutation(
    checkAiConnectionMutationOptions(queryClient),
    queryClient,
  );
  // The answer of the last check, for the connection the card is about.
  const answer =
    check.data &&
    check.variables &&
    (stopped === null || check.variables.connectionId === stopped.connection)
      ? check.data
      : undefined;
  const sendAsPerson = useSendAsPerson();
  const press = again ? sendAsPerson?.(again.text, again.resend) : undefined;
  // Fixed on another page: the server said this turn's connection had stopped, and no longer does.
  const fixedElsewhere =
    choice !== undefined &&
    stopped === null &&
    again !== undefined &&
    press !== undefined &&
    (again.stoppedConnection || stoppedTurns.has(again.messageId));
  const working = answer?.ready === true || fixedElsewhere;
  const connection = stopped?.connection ?? check.variables?.connectionId;
  const catalogue = useQuery(
    { ...modelCatalogueQueryOptions(), enabled: stopped !== null },
    queryClient,
  ).data;
  const listed = connection ? connectionOf(catalogue, connection) : undefined;
  // With no default there is no connection to name: whose they are is any listed one's.
  const owner = connection ? listed?.owner : catalogue?.connections?.[0]?.owner;
  const me = useQuery(
    { ...currentUserQueryOptions(), enabled: owner === "organization" },
    queryClient,
  ).data;
  // The problem as it now stands: the last check's, where it answered one, else the server's.
  const problem =
    answer && !answer.ready && answer.problem
      ? answer.problem
      : (stopped?.problem ?? null);
  const connectFix = useConnectAiFix(problem?.code === "not-connected");
  const slot = useStoppedRow();
  // The turn above ended for the reason the server gives for the connection, in words of its own.
  const sameTrouble =
    stopped !== null && refusalOf(stopped.problem.code, slot?.kind);
  const shown =
    (stopped !== null || working) &&
    (!onlyWhenSaid ||
      working ||
      (stopped !== null && said.includes(stopped.problem.detail)) ||
      (sameTrouble && SAID_BY_OPENBOT.has(slot?.kind ?? "")));
  /*
   * The card takes the place of the row above it when the server's sentence is the row's own, or both
   * are the same trouble: the refusal is this card. Once taken it keeps the place while it is drawn,
   * through a check that answers a new sentence or says it works again, since the row's words are no
   * longer true then.
   */
  const matches =
    slot !== null &&
    stopped !== null &&
    (slot.said === stopped.problem.detail || sameTrouble);
  const [took, setTook] = useState(false);
  if (matches && !took) setTook(true);
  const takes = shown && (matches || took);
  useTakeStoppedRow(takes);
  const turn = again?.messageId;
  const drawnStopped = shown && !working;
  useEffect(() => {
    if (drawnStopped && turn !== undefined) stoppedTurns.add(turn);
  }, [drawnStopped, turn]);
  if (!shown) return null;

  if (working || problem === null)
    return (
      <Alert
        className="w-full"
        data-slot="stopped-connection"
        data-state="working"
        variant="success"
      >
        <IconCircleCheck />
        <AlertTitle>Working again.</AlertTitle>
        <AlertDescription>
          {again?.kind === "continue"
            ? "Your Bot can carry on where it stopped."
            : "Send your message again to carry on."}
        </AlertDescription>
        {again && press ? (
          <div className="col-start-2 mt-2">
            <Button onClick={press} size="sm">
              {again.kind === "continue" ? "Continue" : "Send again"}
            </Button>
          </div>
        ) : null}
      </Alert>
    );

  const canFix =
    owner === "personal" ||
    (owner === "organization" && isOrganizationAdmin(me?.role));
  const card = drawn(
    problem,
    stopped?.connection ?? null,
    listed,
    owner,
    canFix,
    connectFix,
  );
  const Icon = card.icon;
  // The connection Check again asks about, where the problem is one a check can clear.
  const checkable: Omit<CheckVariables, "channelId"> | null =
    CHECKED_AGAIN.has(problem.code) &&
    connection &&
    (owner === "personal" || owner === "organization")
      ? { connectionId: connection, scope: owner }
      : null;
  const state = check.isPending
    ? "checking"
    : check.isError
      ? "check-failed"
      : answer
        ? "still-broken"
        : "idle";
  // Said by the card in the row's place, or where nothing above says it.
  const sentence =
    takes || !said.includes(problem.detail) || answer !== undefined;
  // The row's own line while nothing newer is known: it has the provider's words.
  const line =
    takes &&
    slot &&
    sameTrouble &&
    answer === undefined &&
    !connectionSaysItBetter(problem.code, slot.kind)
      ? slot.line
      : problem.detail;
  // What the row offered for the turn itself, kept while the card stands in its place.
  const ways = takes ? slot?.ways : null;
  return (
    <Alert
      aria-busy={check.isPending || undefined}
      className="w-full"
      data-code={problem.code}
      data-slot="stopped-connection"
      data-state={state}
      variant="warning"
    >
      <Icon />
      <AlertTitle>{problemTitle(problem.code)}</AlertTitle>
      {sentence ? (
        <AlertDescription className="[overflow-wrap:anywhere]">
          {line}
        </AlertDescription>
      ) : null}
      {takes && slot?.details ? (
        <div className="col-start-2">{slot.details}</div>
      ) : null}
      {takes && slot?.onDismiss ? (
        <AlertAction className="-mr-1 self-start">
          <Button
            aria-label="Dismiss"
            onClick={slot.onDismiss}
            size="icon-sm"
            title="Dismiss"
            variant="ghost"
          >
            <IconX />
          </Button>
        </AlertAction>
      ) : null}
      {state === "still-broken" ? (
        <p className="col-start-2 text-muted-foreground text-xs" role="status">
          Checked again just now. Still not working.
        </p>
      ) : state === "check-failed" ? (
        <p className="col-start-2 text-sm" role="alert">
          {failureSaid(check.error)}
        </p>
      ) : null}
      {card.fix || checkable || ways || (card.otherModel && onChooseModel) ? (
        <div className="col-start-2 mt-2 flex flex-wrap gap-2">
          {card.fix ? (
            <a
              className={cn(buttonVariants({ size: "sm" }))}
              href={card.fix.href}
              {...(card.fix.external
                ? { rel: "noreferrer", target: "_blank" }
                : {})}
            >
              {card.fix.label}
              {card.fix.external ? (
                <IconExternalLink data-icon="inline-end" />
              ) : null}
            </a>
          ) : null}
          {checkable ? (
            <WorkButton
              disabled={check.isPending}
              onClick={() => check.mutate({ ...checkable, channelId })}
              size="sm"
              variant="outline"
            >
              {check.isPending ? "Checking…" : "Check again"}
            </WorkButton>
          ) : null}
          {card.otherModel && onChooseModel ? (
            <Button onClick={onChooseModel} size="sm" variant="outline">
              {CHOOSE_ANOTHER_MODEL}
            </Button>
          ) : null}
          {ways}
        </div>
      ) : null}
    </Alert>
  );
}
