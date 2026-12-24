import type {
  AppAction,
  AppsCallResult,
  ModelStreamArgs,
  ModelStreamResult,
  PageDocument,
  PageStorageScope,
  PageUser,
} from "@openbot/shared/artifacts/page-protocol";
import {
  askArtifactPageModel,
  callArtifactPageAppAction,
  deleteArtifactPageDocument,
  getArtifactPageDocument,
  getArtifactPageUser,
  listArtifactPageAppActions,
  listArtifactPageDocuments,
  putArtifactPageDocument,
} from "@/lib/api/generated/artifact-pages/artifact-pages";
import type { ArtifactPageDocument } from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";

/**
 * What a page artifact asks of the person viewing it, called as them through the generated client
 * (api/openapi/artifact-pages.yaml). These are the third kind of request in openbot-data-access: a
 * call made for a page, not cached state, so plain functions with no cache key, each answering with
 * its value or throwing a `PageCallError` whose code the capability host hands the page.
 *
 * Nothing a page sends is read as anything but data: keys and values go to the server as JSON, and
 * what comes back goes to the page as JSON. None of it is drawn, evaluated or put into the viewer.
 */

/** Why a page's call didn't go through, as the page protocol names it (`ViewerResult.code`). */
export type PageCallFailure =
  | "denied"
  | "unavailable"
  | "conflict"
  | "invalid"
  | "failed"
  | "cancelled";

export class PageCallError extends Error {
  readonly code: PageCallFailure;
  constructor(message: string, code: PageCallFailure) {
    super(message);
    this.name = "PageCallError";
    this.code = code;
  }
}

/** A refusal from the server, as the page is told it. */
export function pageCallFailure(error: unknown): PageCallError {
  if (error instanceof PageCallError) return error;
  if (error instanceof DOMException && error.name === "AbortError")
    return new PageCallError("Stopped.", "cancelled");
  if (error instanceof ClientError) {
    const said = error.said ?? error.message;
    if (error.code === "ARTIFACT_PAGE_PERMISSION_REQUIRED")
      return new PageCallError(said, "denied");
    if (error.code === "ARTIFACT_PAGE_DOCUMENT_CHANGED")
      return new PageCallError(said, "conflict");
    if (error.code === "ARTIFACT_PAGE_CAPABILITY_UNAVAILABLE")
      return new PageCallError(said, "unavailable");
    if (error.status === 400) return new PageCallError(said, "invalid");
    if (error.status === 403) return new PageCallError(said, "denied");
    return new PageCallError(said, "failed");
  }
  return new PageCallError("That didn't work. Try again.", "failed");
}

function documentOf(document: ArtifactPageDocument): PageDocument {
  return {
    key: document.key,
    value: document.value,
    version: document.version,
    updatedAt: document.updatedAt,
    updatedBy: document.updatedBy,
  };
}

// ---- storage ----

/** One document, or null when there is none. */
export async function getPageDocument(
  artifactId: string,
  scope: PageStorageScope,
  key: string,
  signal?: AbortSignal,
): Promise<PageDocument | null> {
  try {
    return documentOf(
      await getArtifactPageDocument(organizationId(), artifactId, scope, key, {
        signal,
      }),
    );
  } catch (error) {
    if (error instanceof ClientError && error.status === 404) return null;
    throw pageCallFailure(error);
  }
}

export async function setPageDocument(
  artifactId: string,
  args: {
    scope: PageStorageScope;
    key: string;
    value: unknown;
    ifVersion?: number;
  },
  signal?: AbortSignal,
): Promise<PageDocument> {
  try {
    return documentOf(
      await putArtifactPageDocument(
        organizationId(),
        artifactId,
        args.scope,
        args.key,
        {
          value: args.value,
          ...(args.ifVersion === undefined
            ? {}
            : { ifVersion: args.ifVersion }),
        },
        { "Idempotency-Key": idempotencyKey() },
        { signal },
      ),
    );
  } catch (error) {
    throw pageCallFailure(error);
  }
}

export async function deletePageDocument(
  artifactId: string,
  args: { scope: PageStorageScope; key: string; ifVersion?: number },
  signal?: AbortSignal,
): Promise<null> {
  try {
    await deleteArtifactPageDocument(
      organizationId(),
      artifactId,
      args.scope,
      args.key,
      { "Idempotency-Key": idempotencyKey() },
      args.ifVersion === undefined ? undefined : { ifVersion: args.ifVersion },
      { signal },
    );
    return null;
  } catch (error) {
    if (error instanceof ClientError && error.status === 404) return null;
    throw pageCallFailure(error);
  }
}

/** Most documents read for one list: the server keeps at most 500 per place. */
const MOST_DOCUMENT_PAGES = 10;

export async function listPageDocuments(
  artifactId: string,
  args: { scope: PageStorageScope; prefix?: string },
  signal?: AbortSignal,
): Promise<PageDocument[]> {
  try {
    const documents: PageDocument[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MOST_DOCUMENT_PAGES; page += 1) {
      const answer = await listArtifactPageDocuments(
        organizationId(),
        artifactId,
        args.scope,
        {
          limit: 100,
          ...(args.prefix ? { prefix: args.prefix } : {}),
          ...(cursor ? { cursor } : {}),
        },
        { signal },
      );
      documents.push(...answer.documents.map(documentOf));
      if (!answer.nextCursor) break;
      cursor = answer.nextCursor;
    }
    return documents;
  } catch (error) {
    throw pageCallFailure(error);
  }
}

// ---- apps ----

const MOST_ACTION_PAGES = 10;

export async function listPageAppActions(
  artifactId: string,
  signal?: AbortSignal,
): Promise<AppAction[]> {
  try {
    const actions: AppAction[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MOST_ACTION_PAGES; page += 1) {
      const answer = await listArtifactPageAppActions(
        organizationId(),
        artifactId,
        { limit: 100, ...(cursor ? { cursor } : {}) },
        { signal },
      );
      actions.push(...answer.actions);
      if (!answer.nextCursor) break;
      cursor = answer.nextCursor;
    }
    return actions;
  } catch (error) {
    throw pageCallFailure(error);
  }
}

export async function callPageAppAction(
  artifactId: string,
  args: { action: string; args?: Record<string, unknown> },
  signal?: AbortSignal,
): Promise<AppsCallResult> {
  try {
    const answer = await callArtifactPageAppAction(
      organizationId(),
      artifactId,
      { action: args.action, args: args.args ?? {} },
      { "Idempotency-Key": idempotencyKey() },
      { signal },
    );
    return { refused: answer.refused, result: answer.result };
  } catch (error) {
    throw pageCallFailure(error);
  }
}

// ---- user ----

export async function getPageUser(
  artifactId: string,
  signal?: AbortSignal,
): Promise<PageUser> {
  try {
    const user = await getArtifactPageUser(organizationId(), artifactId, {
      signal,
    });
    return {
      id: user.id,
      name: user.name,
      image: user.image,
      isOwner: user.isOwner,
    };
  } catch (error) {
    throw pageCallFailure(error);
  }
}

// ---- model ----

/** One server-sent event, as `readEvents` finds it. */
type SentEvent = { event: string; data: string };

/**
 * Server-sent events from a stream of bytes, one at a time, as the WHATWG event-stream format has
 * them: lines up to a blank one, `event:` and `data:` fields, comments (`:`) ignored.
 */
export async function* readEvents(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<SentEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let event = "message";
  let data: string[] = [];
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += done
        ? decoder.decode()
        : decoder.decode(value, { stream: true });
      let newline = buffer.search(/\r\n|\n|\r/);
      while (newline !== -1) {
        const line = buffer.slice(0, newline);
        const width = buffer.startsWith("\r\n", newline) ? 2 : 1;
        buffer = buffer.slice(newline + width);
        if (line === "") {
          if (data.length > 0) yield { event, data: data.join("\n") };
          event = "message";
          data = [];
        } else if (!line.startsWith(":")) {
          const colon = line.indexOf(":");
          const field = colon === -1 ? line : line.slice(0, colon);
          const raw = colon === -1 ? "" : line.slice(colon + 1);
          const given = raw.startsWith(" ") ? raw.slice(1) : raw;
          if (field === "event") event = given;
          else if (field === "data") data.push(given);
        }
        newline = buffer.search(/\r\n|\n|\r/);
      }
      if (done) break;
    }
    if (data.length > 0) yield { event, data: data.join("\n") };
  } finally {
    reader.releaseLock();
  }
}

function jsonOf(data: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(data) as unknown;
    return typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * Ask the organization's model for a page, as the viewer, calling `onText` with each piece of the
 * answer as it arrives, and answering the whole of it.
 *
 * Through the generated `askArtifactPageModel`: its `onResponse` hands over the answer before its body
 * is read, and a copy of that body is read here as it streams, while the client reads the original to
 * its end (lib/api/request.ts reads `text/event-stream` as text). A refusal before the first piece is
 * a problem the client throws; a failure partway is the stream's `error` event.
 */
export async function askPageModel(
  artifactId: string,
  args: ModelStreamArgs,
  onText: (text: string) => void,
  signal?: AbortSignal,
): Promise<ModelStreamResult> {
  let reading: Promise<ModelStreamResult> | undefined;
  try {
    const whole = askArtifactPageModel(
      organizationId(),
      artifactId,
      {
        messages: args.messages,
        ...(args.system ? { system: args.system } : {}),
        ...(args.maxTokens ? { maxTokens: args.maxTokens } : {}),
      },
      { "Idempotency-Key": idempotencyKey() },
      {
        signal,
        onResponse: (response) => {
          const copy = response.clone().body;
          if (copy) reading = streamed(copy, onText);
        },
      },
    );
    await whole;
    if (!reading) throw new PageCallError("The model sent nothing.", "failed");
    return await reading;
  } catch (error) {
    // Stopped or refused: the copy's own reading ends with it, and nobody waits on it.
    reading?.catch(() => undefined);
    throw pageCallFailure(error);
  }
}

async function streamed(
  body: ReadableStream<Uint8Array>,
  onText: (text: string) => void,
): Promise<ModelStreamResult> {
  let text = "";
  for await (const { event, data } of readEvents(body)) {
    const fields = jsonOf(data);
    if (event === "delta" && typeof fields.text === "string") {
      text += fields.text;
      onText(fields.text);
    } else if (event === "done") {
      return {
        text,
        stopReason:
          typeof fields.stopReason === "string" ? fields.stopReason : "end",
      };
    } else if (event === "error") {
      throw new PageCallError(
        typeof fields.detail === "string"
          ? fields.detail
          : "The model stopped answering. Try again.",
        "failed",
      );
    }
  }
  // The stream ended without saying it was done: what arrived is the answer.
  return { text, stopReason: "end" };
}
