import {
  hashKey,
  mutationOptions,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import type {
  AiConnection,
  AiConnectionEntry,
  AiConnectionInput,
  AiConnectionProvider,
  AiSignIn,
  AiSignInInputMethod,
  AiSignInStatus,
  PersonalAiConnection,
} from "@/lib/api/generated/model";
import {
  checkAiConnection,
  checkPersonalAiConnection,
  connectAiConnection,
  connectPersonalAiConnection,
  deleteAiConnection,
  deletePersonalAiConnection,
  finishAiSignIn,
  finishPersonalAiSignIn,
  getAiConnection,
  getAiSignIn,
  getPersonalAiSignIn,
  makeAiConnectionDefault,
  makePersonalAiConnectionDefault,
  removeAiConnection,
  removePersonalAiConnection,
  replaceAiConnection,
  replacePersonalAiConnection,
  startAiSignIn,
  startPersonalAiSignIn,
} from "@/lib/api/generated/models/models";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { channelKeys } from "@/lib/channels/queries";
import { desktopKeys } from "@/lib/desktop/queries";
import { inBackground } from "@/lib/in-background";
import { modelKeys } from "@/lib/models/queries";
import { optimistically } from "@/lib/optimistic";
import { attemptHeader, type ConnectAttempt } from "./attempt";
import type { DescribedConnection } from "./describe";
import { prepareAiConnection, settleAiConnection } from "./desktop";
import {
  type AiConnections,
  aiConnectionKeys,
  type ConnectionScope,
} from "./queries";

const FALLBACK = "Couldn't change the AI connection. Try again.";

/** Where the switch is, for the button that started it to say. */
export type ConnectPhase = "starting" | "checking" | "finishing";

export type ConnectVariables = {
  input: AiConnectionInput;
  /** In an OpenBot Desktop that changes the connection in place: it starts and settles engines. */
  desktop: boolean;
  onPhase?: (phase: ConnectPhase) => void;
  /** The try it is part of (attempt.ts). */
  attempt?: ConnectAttempt;
};

/** What a switch ends with: the connection in use, and anything Desktop couldn't finish after it. */
export type Connected = {
  connection: DescribedConnection;
  /** Desktop's sentence when it couldn't record the switch or move the default Bot. */
  desktopProblem: string | null;
  /**
   * Whether a run with no pick now uses it, as the server answered one more connection
   * (connectAiConnection). Absent from a switch, which always makes it the one in use.
   */
  isDefault?: boolean;
  /**
   * The server's answer whole, which the write puts in the cache: the connection in use, the
   * person's own with the server's verdicts, or the entry as listed. Screens read the fields above.
   */
  answer?:
    | { current: AiConnection }
    | { personal: PersonalAiConnection }
    | { entry: AiConnectionEntry };
};

/**
 * Switch the AI connection with no restart. The server checks it with the provider before it saves
 * anything; a refusal throws its one sentence and the connection in use keeps running.
 *
 * In Desktop the order is the contract's: a plan's engine starts first (prepare), then the server
 * switches, then Desktop settles to it. When anything before the switch fails, Desktop settles back
 * to the connection the server still reports, which stops whatever prepare started.
 */
export async function connectAi({
  input,
  desktop,
  onPhase,
  attempt,
}: ConnectVariables): Promise<Connected> {
  try {
    if (desktop && input.login === "plan") {
      onPhase?.("starting");
      await prepareAiConnection(input.provider, input.login);
    }
    onPhase?.("checking");
    const connection = await replaceAiConnection(
      organizationId(),
      input,
      {
        "Idempotency-Key": idempotencyKey(),
        ...(await attemptHeader(attempt)),
      },
      { fallback: FALLBACK },
    );
    let desktopProblem: string | null = null;
    if (desktop && connection.provider && connection.login) {
      onPhase?.("finishing");
      try {
        await settleAiConnection({
          provider: connection.provider,
          login: connection.login,
          model: connection.model,
          endpointHost: connection.endpointHost,
        });
      } catch (error) {
        desktopProblem =
          error instanceof Error
            ? error.message
            : "OpenBot Desktop couldn't finish the switch.";
      }
    }
    return { connection, desktopProblem, answer: { current: connection } };
  } catch (error) {
    if (desktop) await settleBack();
    throw error;
  }
}

/** Desktop back on the connection the server still uses. Best effort: the refusal is the news. */
async function settleBack() {
  try {
    const current = await getAiConnection(organizationId());
    if (current.provider && current.login)
      await settleAiConnection({
        provider: current.provider,
        login: current.login,
        model: current.model,
        endpointHost: current.endpointHost,
      });
  } catch {
    // Nothing to put back, or Desktop can't say: the person reads the refusal either way.
  }
}

/**
 * The switch, for a dialog. The server answers the connection now in use, which goes in the cache
 * at once, so the dialog's Connected step and the row under it draw it in the frame the answer
 * lands in. Behind them the model catalogue (which provider's models a person may pick), every
 * conversation's model choice and the lists are read again, since a pick the new provider doesn't
 * offer is now set aside.
 */
export function connectAiMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (variables: ConnectVariables) => connectAi(variables),
    onSuccess: ({ answer }) => {
      const list = aiConnectionKeys.list("organization");
      const first =
        queryClient.getQueryData<AiConnections | null>(list)?.connections
          .length === 0;
      if (answer && "current" in answer)
        queryClient.setQueryData(aiConnectionKeys.current, answer.current);
      readAgain(queryClient, aiConnectionKeys.current);
      /*
       * Still waited for in one case: the first connection, made from the one row Settings draws
       * while the list is empty. With one in it Settings draws the list instead, and the row and
       * this dialog go with it; the answer names no entry to draw it from now. Waiting keeps the
       * dialog from showing Connected and then vanishing.
       */
      if (first)
        // The read readAgain started, not a second one.
        return queryClient.refetchQueries(
          { queryKey: list },
          { cancelRefetch: false },
        );
    },
  });
}

/**
 * Every AI connection this page has read, and what follows from it, read again behind the screen
 * (lib/in-background.ts): a write puts what its own answer says in the cache first, and the press
 * never waits for a second round trip. `answered` is the read that answer filled in whole, left as
 * it is.
 *
 * The person's own is read again even while nothing observes it (`refetchType: "all"`): a person
 * connecting in onboarding has no screen on it. The `_authed` gate never takes it while it is out of
 * date: `aiConnectionRequired` waits for this read (queries.ts).
 */
function readAgain(queryClient: QueryClient, answered?: QueryKey) {
  const kept = answered ? hashKey(answered) : null;
  const personal = hashKey(aiConnectionKeys.personal);
  inBackground(
    kept === personal
      ? Promise.resolve()
      : queryClient.invalidateQueries({
          queryKey: aiConnectionKeys.personal,
          exact: true,
          refetchType: "all",
        }),
    queryClient.invalidateQueries({
      queryKey: aiConnectionKeys.all,
      predicate: (query) => {
        const at = hashKey(query.queryKey);
        return at !== kept && at !== personal;
      },
    }),
    queryClient.invalidateQueries({ queryKey: modelKeys.all }),
    queryClient.invalidateQueries({ queryKey: desktopKeys.aiConnection }),
  );
}

/** A list with `entry` as the server answered it: in its place when listed, else at the end. */
function withEntry(
  list: AiConnections | null | undefined,
  entry: AiConnectionEntry,
): AiConnections | null | undefined {
  if (!list) return list;
  const listed = list.connections.some((one) => one.id === entry.id);
  const connections = listed
    ? list.connections.map((one) => (one.id === entry.id ? entry : one))
    : [...list.connections, entry];
  return {
    ...list,
    // One default: the server's answer says this one is it, so no other is.
    connections: entry.isDefault
      ? connections.map((one) =>
          one.id === entry.id ? one : { ...one, isDefault: false },
        )
      : connections,
  };
}

/**
 * Disconnect the organization's AI (deleteAiConnection). The server revokes the key it used and
 * keeps the others for a later switch. Everyone's runs then use their own AI where they connected
 * one (OpenBot Cloud), and nobody else's run until an admin connects another.
 */
export function disconnectAiMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (): Promise<AiConnection> =>
      deleteAiConnection(
        organizationId(),
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't disconnect the AI. Try again." },
      ),
    // The answer is the connection as it now is: the row under the dialog says it at once.
    onSuccess: (connection) => {
      queryClient.setQueryData(aiConnectionKeys.current, connection);
      readAgain(queryClient, aiConnectionKeys.current);
    },
  });
}

const PERSONAL_FALLBACK = "Couldn't connect your AI. Try again.";

/**
 * Connect the person's own AI: a key, an address, or a sign-in through OpenBot the server kept for
 * them (a plan or a provider's sign-in). The server checks it with the provider before it saves anything; a refusal
 * throws its one sentence and nothing changes. Never Desktop's engines: the server runs this
 * person's Bots, so `desktop` and its phases have nothing to do here.
 */
export function connectPersonalAiMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async ({
      input,
      attempt,
    }: ConnectVariables): Promise<Connected> => {
      const personal = await replacePersonalAiConnection(
        organizationId(),
        "me",
        input,
        {
          "Idempotency-Key": idempotencyKey(),
          ...(await attemptHeader(attempt)),
        },
        { fallback: PERSONAL_FALLBACK },
      );
      return {
        connection: personal.connection,
        desktopProblem: null,
        answer: { personal },
      };
    },
    /*
     * The answer is the person's whole AI connection with the server's verdicts (`uses`), which the
     * `_authed` gate and onboarding's button read: in the cache before the press is done.
     */
    onSuccess: ({ answer }) => {
      if (answer && "personal" in answer)
        queryClient.setQueryData(aiConnectionKeys.personal, answer.personal);
      readAgain(queryClient, aiConnectionKeys.personal);
    },
  });
}

/**
 * Remove the person's own AI. Their runs use the organization's where it has one; where it has none
 * and one is required, the answer says so (`uses` none) and the app sends them to connect again.
 */
export function removePersonalAiMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (): Promise<PersonalAiConnection> =>
      deletePersonalAiConnection(
        organizationId(),
        "me",
        { "Idempotency-Key": idempotencyKey() },
        { fallback: "Couldn't remove your AI. Try again." },
      ),
    // As connecting it: the answer, with the server's verdicts, is what the gate reads next.
    onSuccess: (personal) => {
      queryClient.setQueryData(aiConnectionKeys.personal, personal);
      readAgain(queryClient, aiConnectionKeys.personal);
    },
  });
}

/** What a sign-in's start may carry: Desktop's port, and the try it is part of (attempt.ts). */
export type SignInStart = { loopbackPort?: number; attempt?: ConnectAttempt };

/**
 * A sign-in to an AI provider that the server runs itself, for the person's own AI. Not a cached
 * read nor a write somebody asked to keep: a step on the way to connecting, so plain functions.
 * What the provider hands back never comes to the browser. Once approved, connecting uses it: a
 * plan with `login: plan` or an xAI sign-in with `login: oauth`.
 *
 * `method` only for a provider with more than one way in: ChatGPT signs in in the browser unless
 * asked for `device`, its code sign-in. Left out, the server's default.
 *
 * `loopbackPort`, for Claude inside OpenBot Desktop: the port Desktop listens on for Claude's
 * redirect (sign-in-redirect.ts), so the person pastes nothing.
 */
export async function startPersonalSignIn(
  provider: AiConnectionProvider,
  method?: AiSignInInputMethod,
  options?: SignInStart,
): Promise<AiSignIn> {
  return startPersonalAiSignIn(
    organizationId(),
    "me",
    {
      provider,
      ...(method ? { method } : {}),
      ...(options?.loopbackPort !== undefined
        ? { loopbackPort: options.loopbackPort }
        : {}),
    },
    {
      "Idempotency-Key": idempotencyKey(),
      ...(await attemptHeader(options?.attempt)),
    },
    { fallback: "Couldn't start the sign-in. Try again." },
  );
}

export function readPersonalSignIn(signInId: string): Promise<AiSignInStatus> {
  return getPersonalAiSignIn(organizationId(), "me", signInId, {
    fallback: "Couldn't check the sign-in. Try again.",
  });
}

/**
 * Finish a sign-in whose `finish` is `code`: what the person pasted, as they pasted it. For a Claude
 * plan the code Claude's page showed, for ChatGPT the address ChatGPT sent their browser to. The
 * answer says where the sign-in stands; never a key.
 */
export function finishPersonalSignIn(
  signInId: string,
  code: string,
): Promise<AiSignInStatus> {
  return finishPersonalAiSignIn(
    organizationId(),
    "me",
    signInId,
    { code },
    { "Idempotency-Key": idempotencyKey() },
    { fallback: "Couldn't check the code. Try again." },
  );
}

/** The three steps of a sign-in the server runs, for one scope. */
export type SignInSteps = {
  start: (
    provider: AiConnectionProvider,
    method?: AiSignInInputMethod,
    options?: SignInStart,
  ) => Promise<AiSignIn>;
  read: (signInId: string) => Promise<AiSignInStatus>;
  finish: (signInId: string, code: string) => Promise<AiSignInStatus>;
};

export const personalSignInSteps: SignInSteps = {
  start: startPersonalSignIn,
  read: readPersonalSignIn,
  finish: finishPersonalSignIn,
};

/**
 * The organization's sign-in (startAiSignIn), which an admin runs for everyone: what the provider
 * hands back is kept for the organization, and connected with connectAiConnection.
 */
export const organizationSignInSteps: SignInSteps = {
  start: async (provider, method, options) =>
    startAiSignIn(
      organizationId(),
      {
        provider,
        ...(method ? { method } : {}),
        ...(options?.loopbackPort !== undefined
          ? { loopbackPort: options.loopbackPort }
          : {}),
      },
      {
        "Idempotency-Key": idempotencyKey(),
        ...(await attemptHeader(options?.attempt)),
      },
      { fallback: "Couldn't start the sign-in. Try again." },
    ),
  read: (signInId) =>
    getAiSignIn(organizationId(), signInId, {
      fallback: "Couldn't check the sign-in. Try again.",
    }),
  finish: (signInId, code) =>
    finishAiSignIn(
      organizationId(),
      signInId,
      { code },
      { "Idempotency-Key": idempotencyKey() },
      { fallback: "Couldn't check the code. Try again." },
    ),
};

export function signInStepsFor(scope: ConnectionScope): SignInSteps {
  return scope === "organization"
    ? organizationSignInSteps
    : personalSignInSteps;
}

/*
 * Several AI connections at once: connect one more, make one the default, remove one. Each puts
 * what the server answered in the list at once, then reads every AI connection again behind the
 * screen, with the models and every conversation's choice, since which models a person may pick
 * follows from them.
 */

/**
 * Connect one more AI connection beside the others (connectAiConnection). The server's answer is
 * the connection as saved (its id kept when it replaced one): in the list at once, so the chooser
 * goes back to it with the check drawn. Whether the person's runs now have an AI (`uses`, which
 * onboarding's button and the gate read) is the server's verdict, not in this answer: read again.
 */
export function addAiConnectionMutationOptions(
  queryClient: QueryClient,
  scope: ConnectionScope,
) {
  return mutationOptions({
    mutationFn: async ({
      input,
      desktop,
      onPhase,
      attempt,
    }: ConnectVariables): Promise<Connected> => {
      if (scope === "organization" && desktop && input.login === "plan")
        return addDesktopPlan(input, onPhase, attempt);
      const connection =
        scope === "organization"
          ? await connectAiConnection(
              organizationId(),
              input,
              {
                "Idempotency-Key": idempotencyKey(),
                ...(await attemptHeader(attempt)),
              },
              { fallback: FALLBACK },
            )
          : await connectPersonalAiConnection(
              organizationId(),
              "me",
              input,
              {
                "Idempotency-Key": idempotencyKey(),
                ...(await attemptHeader(attempt)),
              },
              { fallback: PERSONAL_FALLBACK },
            );
      return {
        connection,
        desktopProblem: null,
        isDefault: connection.isDefault,
        answer: { entry: connection },
      };
    },
    onSuccess: ({ answer }) => {
      if (answer && "entry" in answer)
        queryClient.setQueryData<AiConnections | null>(
          aiConnectionKeys.list(scope),
          (list) => withEntry(list, answer.entry),
        );
      readAgain(queryClient);
    },
  });
}

/**
 * A ChatGPT or Claude plan connected beside the others inside OpenBot Desktop. Desktop runs a plan's
 * engine only beside the default, so a plan connected there runs only as the default: it becomes the
 * default as it is connected, in the order a switch takes (`connectAi`): the plan's engine starts
 * (prepare), the server connects it and makes it the default, and Desktop settles to it. The other
 * connections stay connected. When anything before that fails, Desktop settles back.
 */
async function addDesktopPlan(
  input: AiConnectionInput,
  onPhase?: (phase: ConnectPhase) => void,
  attempt?: ConnectAttempt,
): Promise<Connected> {
  try {
    onPhase?.("starting");
    await prepareAiConnection(input.provider, input.login);
    onPhase?.("checking");
    const added = await connectAiConnection(
      organizationId(),
      input,
      {
        "Idempotency-Key": idempotencyKey(),
        ...(await attemptHeader(attempt)),
      },
      { fallback: FALLBACK },
    );
    const connection = added.isDefault
      ? added
      : await makeAiConnectionDefault(
          organizationId(),
          added.id,
          { "Idempotency-Key": idempotencyKey() },
          { fallback: "Couldn't make it the default. Try again." },
        );
    let desktopProblem: string | null = null;
    if (connection.login) {
      onPhase?.("finishing");
      try {
        await settleAiConnection({
          provider: connection.provider,
          login: connection.login,
          model: connection.model,
          endpointHost: connection.endpointHost,
        });
      } catch (error) {
        desktopProblem =
          error instanceof Error
            ? error.message
            : "OpenBot Desktop couldn't finish the switch.";
      }
    }
    return {
      connection,
      desktopProblem,
      isDefault: connection.isDefault,
      answer: { entry: connection },
    };
  } catch (error) {
    await settleBack();
    throw error;
  }
}

export type MakeDefaultVariables = {
  entry: AiConnectionEntry;
  /** In an OpenBot Desktop that changes the connection in place: a plan's engine starts first. */
  desktop: boolean;
};

/**
 * Make one connection the default. In Desktop the order is connectAi's: a plan's engine starts
 * first, then the server, then Desktop settles to it; anything failing before settles back.
 */
async function makeDefault(
  scope: ConnectionScope,
  { entry, desktop }: MakeDefaultVariables,
): Promise<AiConnectionEntry> {
  const fallback = "Couldn't make it the default. Try again.";
  if (scope === "personal")
    return makePersonalAiConnectionDefault(
      organizationId(),
      "me",
      entry.id,
      { "Idempotency-Key": idempotencyKey() },
      { fallback },
    );
  try {
    // A plan is only ever OpenAI's or Anthropic's; an answer can name a provider this app doesn't know.
    if (
      desktop &&
      entry.login === "plan" &&
      (entry.provider === "openai" || entry.provider === "anthropic")
    )
      await prepareAiConnection(entry.provider, entry.login);
    const made = await makeAiConnectionDefault(
      organizationId(),
      entry.id,
      { "Idempotency-Key": idempotencyKey() },
      { fallback },
    );
    if (desktop)
      await settleAiConnection({
        provider: made.provider,
        login: made.login,
        model: made.model,
        endpointHost: made.endpointHost,
      }).catch(() => {});
    return made;
  } catch (error) {
    if (desktop) await settleBack();
    throw error;
  }
}

/**
 * Make default is a choice in place: the connection shows as the default from the press, dimmed
 * while the server hasn't answered, and goes back with the server's sentence when it refuses
 * (lib/optimistic.ts). Either way every AI connection is read again behind the screen once the last
 * of these is settled: a refusal (409: the connection can't run now) also means the list read here
 * is out of date.
 */
export function makeDefaultAiConnectionMutationOptions(
  queryClient: QueryClient,
  scope: ConnectionScope,
) {
  const list = aiConnectionKeys.list(scope);
  return mutationOptions({
    mutationFn: (variables: MakeDefaultVariables) =>
      makeDefault(scope, variables),
    ...optimistically<MakeDefaultVariables, AiConnections | null>(queryClient, {
      mutationKey: ["ai-connection", "make-default", scope],
      queryKey: list,
      apply: (shown, { entry }) =>
        shown
          ? {
              ...shown,
              connections: shown.connections.map((one) => ({
                ...one,
                isDefault: one.id === entry.id,
              })),
            }
          : shown,
      refresh: [aiConnectionKeys.all, modelKeys.all, desktopKeys.aiConnection],
    }),
    // The server's answer, the new default as it now is, over the guess.
    onSuccess: (made) =>
      queryClient.setQueryData<AiConnections | null>(list, (shown) =>
        withEntry(shown, made),
      ),
  });
}

export type CheckVariables = {
  /** The connection's id, as the model catalogue and a conversation's `stopped` name it. */
  connectionId: string;
  /** Whose list it is in: a person's own is checked as theirs, the organization's by any member. */
  scope: ConnectionScope;
  /** The conversation the check was asked from, whose refused turns may now have run. */
  channelId?: string;
};

/**
 * Check a stopped connection again (checkAiConnection, checkPersonalAiConnection): one real model
 * call with its key, once the person has added credit, raised a limit or fixed the model with the
 * provider. The answer is the connection as it now stands: `ready`, or still not with its problem,
 * whose sentence may now say something else.
 *
 * The answer goes in its list at once, and everything that follows from a connection is read again
 * behind the screen: the model catalogue and every conversation's `stopped` (modelKeys.all), and the
 * asking conversation's refused turns, which the server starts again once the connection works.
 */
export function checkAiConnectionMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: ({
      connectionId,
      scope,
    }: CheckVariables): Promise<AiConnectionEntry> =>
      scope === "personal"
        ? checkPersonalAiConnection(
            organizationId(),
            "me",
            connectionId,
            { "Idempotency-Key": idempotencyKey() },
            { fallback: "Couldn't check your AI. Try again." },
          )
        : checkAiConnection(
            organizationId(),
            connectionId,
            { "Idempotency-Key": idempotencyKey() },
            { fallback: "Couldn't check the AI. Try again." },
          ),
    onSuccess: (entry, { scope, channelId }) => {
      queryClient.setQueryData<AiConnections | null>(
        aiConnectionKeys.list(scope),
        (list) => withEntry(list, entry),
      );
      readAgain(queryClient);
      if (channelId !== undefined)
        inBackground(
          queryClient.invalidateQueries({
            queryKey: channelKeys.refusedTurns(channelId),
          }),
        );
    },
  });
}

export type RemoveVariables = {
  id: string;
  /** The connection that takes over as the default, made default before the remove. */
  nextDefault?: AiConnectionEntry;
  desktop?: boolean;
};

/**
 * Remove one connection. The server makes the default move by itself only when a removal leaves
 * exactly one connection; with more left, the one the person chose to take over is made the default
 * first, and only then is this one removed.
 *
 * The row leaves the list when the server has removed it, never before: the answer says nothing
 * more (204), so the list is that list without it, with the one made the default marked so, and
 * everything else is read again behind the screen. A refusal reads it all again too, since the
 * connection may be gone already.
 */
export function removeAiConnectionMutationOptions(
  queryClient: QueryClient,
  scope: ConnectionScope,
) {
  return mutationOptions({
    mutationFn: async ({
      id,
      nextDefault,
      desktop = false,
    }: RemoveVariables): Promise<AiConnectionEntry | null> => {
      const made = nextDefault
        ? await makeDefault(scope, { entry: nextDefault, desktop })
        : null;
      const fallback = "Couldn't disconnect it. Try again.";
      if (scope === "organization")
        await removeAiConnection(
          organizationId(),
          id,
          { "Idempotency-Key": idempotencyKey() },
          { fallback },
        );
      else
        await removePersonalAiConnection(
          organizationId(),
          "me",
          id,
          { "Idempotency-Key": idempotencyKey() },
          { fallback },
        );
      return made;
    },
    onSuccess: (made, { id }) =>
      queryClient.setQueryData<AiConnections | null>(
        aiConnectionKeys.list(scope),
        (shown) => {
          const left = shown
            ? {
                ...shown,
                connections: shown.connections.filter((one) => one.id !== id),
              }
            : shown;
          return made ? withEntry(left, made) : left;
        },
      ),
    onSettled: () => readAgain(queryClient),
  });
}
