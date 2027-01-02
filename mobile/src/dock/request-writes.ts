/**
 * Writes to a request from the dock: answer it, put it off until Later, bring it back, and read it again after an
 * answer lost on the way. The phone's copy of the web app's (app/src/lib/requests/mutations.ts).
 *
 * Each write names the version the person saw, and each goes once however often it is pressed: one Idempotency-Key
 * per write, request and version until the server has given a verdict, and a press while the same write is underway
 * waits for that one rather than sending another. A dropped connection keeps the key, so an answer sent again after
 * "Check again" is the same write, never a second one. Nothing is sent again by itself.
 *
 * The server's refusal as changed or closed (409 REQUEST_CHANGED, REQUEST_CLOSED) carries the request as it stands; the
 * phone's ApiError keeps no body, so it reads the request again (getRequest). Nothing was applied, and the answer that
 * wasn't sent stays the person's, to copy or let go.
 *
 * Kept apart from React Native so it is driven for real in tests/with-packages/dock-writes.check.ts.
 */
import type { QueryClient } from "@tanstack/react-query";
import * as Crypto from "expo-crypto";
import { ApiError, ME, ORGANIZATION_ID } from "../api";
import type { AnswerBotRequestBody, BotRequest } from "../api/generated/model";
import {
  answerRequest,
  bringBackRequest,
  deferRequest,
  getRequest,
} from "../api/generated/requests/requests";
import { KINDS, queries, withRequestNow } from "../queries";
import { saysServerSentence } from "../shared-copy/unsent-words";
import { answerSaid } from "../unsent";

/** One of: a decision on an approval, the person's words on a question, a choice on a paused run. */
export type RequestAnswer = Omit<AnswerBotRequestBody, "version">;

export type Write = "answer" | "later" | "back";

/** How a write ended. */
export type WriteOutcome =
  /** The server took it: the request as it stands now. */
  | { kind: "done"; request: BotRequest }
  /**
   * Refused as changed since the person saw it, or as no longer waiting (answered elsewhere, out of time, withdrawn):
   * the request as it stands, when it could be read, and what was not sent.
   */
  | {
      kind: "conflict";
      code: "REQUEST_CHANGED" | "REQUEST_CLOSED";
      request: BotRequest | undefined;
      unsent: RequestAnswer | undefined;
      /** OpenBot's own sentence for the refusal, when it wrote one: said in place of the dock's. */
      said?: string;
    }
  /** No verdict: the connection dropped, so the server may have it. Offer "Check again", never a replay. */
  | { kind: "lost" }
  /** Refused for another reason, in the server's words. */
  | { kind: "failed"; message: string };

const keys = new Map<string, string>();
const underway = new Map<string, Promise<WriteOutcome>>();
const nameOf = (write: Write, request: Pick<BotRequest, "id" | "version">) =>
  `${write}:${request.id}@${request.version}`;
function keyFor(name: string) {
  let key = keys.get(name);
  if (!key) {
    key = Crypto.randomUUID();
    keys.set(name, key);
  }
  return key;
}

/** Whether this write to this version is on its way now: its buttons wait, others don't. */
export const writing = (
  write: Write,
  request: Pick<BotRequest, "id" | "version">,
) => underway.has(nameOf(write, request));

/** Whether the answer never reached a verdict: the connection dropped, so the server may have it. */
export const lostOnTheWay = (error: unknown) => !(error instanceof ApiError);

/** The request, as the server now has it, in every list of open requests that holds it. */
export function settle(client: QueryClient, request: BotRequest) {
  client.setQueriesData<unknown>(
    { queryKey: [...KINDS.requests, "open"] },
    (held: unknown) => withRequestNow(held, request.id, request),
  );
  client.setQueryData(queries.request(request.id).queryKey, request);
}

/** What else shows a request: the approvals inbox and the Needs you lists. */
function readAgain(client: QueryClient) {
  void client.invalidateQueries({ queryKey: [...KINDS.requests, "open"] });
  void client.invalidateQueries({ queryKey: KINDS.approvals });
  void client.invalidateQueries({ queryKey: KINDS.needsYou });
}

/** The request read again after a refusal or a lost answer, or undefined when it is gone for the person. */
async function current(client: QueryClient, id: string) {
  try {
    const request = await getRequest(ORGANIZATION_ID, ME, id);
    settle(client, request);
    return request;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) {
      client.setQueriesData<unknown>(
        { queryKey: [...KINDS.requests, "open"] },
        (held: unknown) => withRequestNow(held, id, undefined),
      );
      return undefined;
    }
    throw error;
  }
}

async function send(
  client: QueryClient,
  write: Write,
  request: BotRequest,
  call: (headers: { "Idempotency-Key": string }) => Promise<BotRequest>,
  unsent: RequestAnswer | undefined,
): Promise<WriteOutcome> {
  const name = nameOf(write, request);
  try {
    const done = await call({ "Idempotency-Key": keyFor(name) });
    keys.delete(name);
    settle(client, done);
    readAgain(client);
    return { kind: "done", request: done };
  } catch (error) {
    // A verdict from the server ends this write; a dropped connection keeps its key for the same write again.
    if (lostOnTheWay(error)) return { kind: "lost" };
    keys.delete(name);
    const refused = error as ApiError;
    if (refused.status === 409) {
      const now = await current(client, request.id).catch(() => undefined);
      readAgain(client);
      return {
        kind: "conflict",
        code:
          refused.code === "REQUEST_CHANGED" ||
          (now?.state === "open" && now.version !== request.version)
            ? "REQUEST_CHANGED"
            : "REQUEST_CLOSED",
        request: now,
        unsent,
        ...(refused.said?.trim() && saysServerSentence(refused.status)
          ? { said: refused.said.trim() }
          : {}),
      };
    }
    // Said as every answer says it (src/unsent.ts): the server's sentence, never a status.
    return { kind: "failed", message: answerSaid(error) };
  }
}

/** Once per write: a second press while it is underway waits for the first. */
function once(name: string, run: () => Promise<WriteOutcome>) {
  const already = underway.get(name);
  if (already) return already;
  const going = run().finally(() => underway.delete(name));
  underway.set(name, going);
  return going;
}

/** Answer a request, at the version the person saw. */
export function answer(
  client: QueryClient,
  request: BotRequest,
  given: RequestAnswer,
): Promise<WriteOutcome> {
  return once(nameOf("answer", request), () =>
    send(
      client,
      "answer",
      request,
      (headers) =>
        answerRequest(
          ORGANIZATION_ID,
          ME,
          request.id,
          { version: request.version, ...given },
          { headers },
        ),
      given,
    ),
  );
}

/** Put a request off until Later, at the version the person saw. Nothing is decided. */
export function later(
  client: QueryClient,
  request: BotRequest,
): Promise<WriteOutcome> {
  return once(nameOf("later", request), async () => {
    const outcome = await send(
      client,
      "later",
      request,
      (headers) =>
        deferRequest(
          ORGANIZATION_ID,
          ME,
          request.id,
          { version: request.version },
          { headers },
        ),
      undefined,
    );
    keys.delete(nameOf("later", request));
    return outcome;
  });
}

/** Bring a request back from Later, so it waits with the rest again. Nothing is decided. */
export function bringBack(
  client: QueryClient,
  request: BotRequest,
): Promise<WriteOutcome> {
  return once(nameOf("back", request), async () => {
    const outcome = await send(
      client,
      "back",
      request,
      (headers) =>
        bringBackRequest(ORGANIZATION_ID, ME, request.id, { headers }),
      undefined,
    );
    keys.delete(nameOf("back", request));
    return outcome;
  });
}

/**
 * After an answer lost on the way: the request as the server has it now. Still open at the same version, the answer
 * didn't arrive and may be given again (the same key, so it can't land twice); anything else, it did, or the request
 * moved on.
 */
export async function checkAgain(
  client: QueryClient,
  request: BotRequest,
): Promise<
  | { kind: "waiting"; request: BotRequest }
  | { kind: "moved"; request: BotRequest | undefined }
> {
  const now = await current(client, request.id);
  readAgain(client);
  if (now && now.state === "open" && now.version === request.version)
    return { kind: "waiting", request: now };
  keys.delete(nameOf("answer", request));
  return { kind: "moved", request: now };
}
