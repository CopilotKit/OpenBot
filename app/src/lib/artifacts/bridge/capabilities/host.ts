import {
  PAGE_PROTOCOL_VERSION,
  type PageCallRequest,
  type PageCapability,
  type PageStorageScope,
  readPageMessage,
  type ViewerToPage,
} from "@openbot/shared/artifacts/page-protocol";
import type { QueryClient } from "@tanstack/react-query";
import { onArtifactActivity } from "@/lib/artifacts/activity";
import { setPagePermission } from "@/lib/artifacts/page-permissions/mutations";
import {
  askPageModel,
  callPageAppAction,
  deletePageDocument,
  getPageDocument,
  getPageUser,
  listPageAppActions,
  listPageDocuments,
  PageCallError,
  pageCallFailure,
  setPageDocument,
} from "@/lib/artifacts/page-permissions/page-calls";
import {
  type PagePermissions,
  pagePermissionKeys,
  pagePermissionsQueryOptions,
} from "@/lib/artifacts/page-permissions/queries";
import { queryClient as appQueryClient } from "@/query-client";

/**
 * The viewer's side of a page artifact's capabilities: what answers `window.openbot.use(...)` and the
 * calls after it, over the port the sandbox's bridge pins to the page's frame
 * (shared/artifacts/page-protocol.ts has the messages).
 *
 * WHAT IT DOES FOR EACH MESSAGE.
 * - `capability.use`: reads what the person answered before (the server keeps it). A capability not
 *   available here, or one they refused, is `granted: false` at once. One they never answered asks
 *   them, through `askConsent` (the consent dialog), keeps their answer on the server, and grants it
 *   or not. Two asks for the same capability while the dialog is open share the one question.
 * - `capability.call`: only for a capability granted on this page, else `denied`. Calls the API as the
 *   person (lib/artifacts/page-permissions/page-calls.ts), which checks the answer again on its side.
 *   The model's answer streams to the page as `capability.chunk`s before its result, and
 *   `capability.cancel` stops it.
 * - A shared document another viewer wrote (artifactActivity `pageData`) reaches a page granted
 *   storage as `capability.event` `shared-changed`.
 *
 * WHAT IT NEVER DOES. A page's message is data: it is read against the protocol's shapes
 * (`readPageMessage`) and anything else is dropped unanswered. Nothing a page sends is evaluated,
 * drawn as HTML or used to build an address beyond the key and scope the API takes as parameters.
 */

/** The port a page's frame talks on: a MessagePort, or anything that behaves like one. */
export type PagePort = {
  postMessage(message: unknown): void;
  addEventListener(
    type: "message",
    listener: (event: { data: unknown }) => void,
  ): void;
  removeEventListener(
    type: "message",
    listener: (event: { data: unknown }) => void,
  ): void;
  /** A MessagePort delivers nothing to an added listener until started. */
  start?: () => void;
};

/** What the consent dialog is told about the capability it asks for. */
export type ConsentInfo = {
  capability: PageCapability;
  /** For apps: the Bot to offer first, the one that made the artifact when the person may use it. */
  defaultBotId: string | null;
};

/** The person's answer. For apps, `botId` is the Bot the page acts through. */
export type ConsentAnswer = { allow: boolean; botId?: string };

export type PageCapabilityHost = {
  /** Stop answering: removes the listener, stops every stream, and stops listening to the socket. */
  dispose(): void;
};

const KEY = /^[A-Za-z0-9._:-]{1,200}$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function scopeOf(args: Record<string, unknown>): PageStorageScope {
  if (args.scope === "mine" || args.scope === "shared") return args.scope;
  throw new PageCallError('scope must be "mine" or "shared".', "invalid");
}

function keyOf(args: Record<string, unknown>): string {
  if (typeof args.key === "string" && KEY.test(args.key)) return args.key;
  throw new PageCallError(
    "A key is 1 to 200 letters, digits and . _ - : only.",
    "invalid",
  );
}

function versionOf(args: Record<string, unknown>): number | undefined {
  if (args.ifVersion === undefined) return undefined;
  if (Number.isInteger(args.ifVersion) && (args.ifVersion as number) >= 0)
    return args.ifVersion as number;
  throw new PageCallError("ifVersion must be a whole number.", "invalid");
}

function messagesOf(args: Record<string, unknown>) {
  if (!Array.isArray(args.messages) || args.messages.length === 0)
    throw new PageCallError("Send at least one message.", "invalid");
  return args.messages.map((message) => {
    if (
      !isRecord(message) ||
      (message.role !== "user" && message.role !== "assistant") ||
      typeof message.content !== "string" ||
      message.content === ""
    )
      throw new PageCallError(
        'Each message is { role: "user" | "assistant", content: string }.',
        "invalid",
      );
    return { role: message.role, content: message.content } as const;
  });
}

export function createPageCapabilityHost({
  artifactId,
  port,
  askConsent,
  queryClient = appQueryClient,
}: {
  artifactId: string;
  port: PagePort;
  askConsent: (info: ConsentInfo) => Promise<ConsentAnswer>;
  /** The app's one query client; a test passes its own. */
  queryClient?: QueryClient;
}): PageCapabilityHost {
  const granted = new Set<PageCapability>();
  const asking = new Map<PageCapability, Promise<boolean>>();
  const streams = new Map<string, AbortController>();
  let disposed = false;

  const post = (message: ViewerToPage) => {
    if (disposed) return;
    try {
      port.postMessage(message);
    } catch {
      // A port whose frame went away: nothing to tell.
    }
  };

  const fail = (id: string, error: unknown) => {
    const failure = pageCallFailure(error);
    post({
      type: "capability.result",
      id,
      ok: false,
      error: failure.message,
      code: failure.code,
    });
  };

  const permissions = (): Promise<PagePermissions> =>
    queryClient.fetchQuery({
      ...pagePermissionsQueryOptions(artifactId),
      staleTime: 0,
    });

  /** Whether the page may have the capability, asking the person when they never answered. */
  async function decide(capability: PageCapability): Promise<boolean> {
    if (granted.has(capability)) return true;
    const known = await permissions();
    const state = known[capability];
    if (!state.available) return false;
    if (state.decision === "deny") return false;
    if (state.decision === "allow") {
      granted.add(capability);
      return true;
    }
    const answer = await askConsent({
      capability,
      defaultBotId: known.defaultBotId ?? null,
    });
    if (disposed) return false;
    await setPagePermission({
      artifactId,
      capability,
      decision: answer.allow ? "allow" : "deny",
      ...(answer.allow && answer.botId ? { botId: answer.botId } : {}),
    });
    void queryClient.invalidateQueries({
      queryKey: pagePermissionKeys.artifact(artifactId),
    });
    if (answer.allow) granted.add(capability);
    return answer.allow;
  }

  async function use(id: string, capability: PageCapability) {
    try {
      let pending = asking.get(capability);
      if (!pending) {
        pending = decide(capability).finally(() => asking.delete(capability));
        asking.set(capability, pending);
      }
      post({
        type: "capability.result",
        id,
        ok: true,
        value: { granted: await pending, version: PAGE_PROTOCOL_VERSION },
      });
    } catch (error) {
      fail(id, error);
    }
  }

  async function answer(request: PageCallRequest, signal: AbortSignal) {
    const args = isRecord(request.args) ? request.args : {};
    switch (request.capability) {
      case "storage": {
        const scope = scopeOf(args);
        if (request.method === "get")
          return getPageDocument(artifactId, scope, keyOf(args), signal);
        if (request.method === "set") {
          if (!("value" in args))
            throw new PageCallError("Give the value to save.", "invalid");
          return setPageDocument(
            artifactId,
            {
              scope,
              key: keyOf(args),
              value: args.value,
              ifVersion: versionOf(args),
            },
            signal,
          );
        }
        if (request.method === "delete")
          return deletePageDocument(
            artifactId,
            { scope, key: keyOf(args), ifVersion: versionOf(args) },
            signal,
          );
        const prefix =
          typeof args.prefix === "string" && args.prefix.length <= 200
            ? args.prefix
            : undefined;
        return listPageDocuments(artifactId, { scope, prefix }, signal);
      }
      case "model":
        return askPageModel(
          artifactId,
          {
            messages: messagesOf(args),
            ...(typeof args.system === "string" ? { system: args.system } : {}),
            ...(Number.isInteger(args.maxTokens)
              ? { maxTokens: args.maxTokens as number }
              : {}),
          },
          (text) =>
            post({ type: "capability.chunk", id: request.id, chunk: { text } }),
          signal,
        );
      case "apps":
        if (request.method === "list")
          return listPageAppActions(artifactId, signal);
        if (typeof args.action !== "string" || args.action === "")
          throw new PageCallError("Name the action to run.", "invalid");
        return callPageAppAction(
          artifactId,
          {
            action: args.action,
            args: isRecord(args.args) ? args.args : {},
          },
          signal,
        );
      case "user":
        return getPageUser(artifactId, signal);
    }
  }

  async function call(request: PageCallRequest) {
    if (!granted.has(request.capability)) {
      fail(
        request.id,
        new PageCallError(
          `Ask for ${request.capability} with openbot.use("${request.capability}") first.`,
          "denied",
        ),
      );
      return;
    }
    const controller = new AbortController();
    streams.set(request.id, controller);
    try {
      const value = await answer(request, controller.signal);
      post({ type: "capability.result", id: request.id, ok: true, value });
    } catch (error) {
      fail(
        request.id,
        controller.signal.aborted
          ? new DOMException("Stopped.", "AbortError")
          : error,
      );
    } finally {
      streams.delete(request.id);
    }
  }

  const listener = (event: { data: unknown }) => {
    const message = readPageMessage(event.data);
    if (!message) return;
    if (message.type === "capability.use")
      void use(message.id, message.capability);
    else if (message.type === "capability.call") void call(message);
    else streams.get(message.id)?.abort();
  };
  port.addEventListener("message", listener);
  port.start?.();

  const stopListening = onArtifactActivity(artifactId, (activity) => {
    if (!granted.has("storage")) return;
    if (!activity.artifactChanged.includes("pageData")) return;
    post({
      type: "capability.event",
      capability: "storage",
      event: "shared-changed",
      data: { key: activity.documentKey ?? null },
    });
  });

  return {
    dispose() {
      if (disposed) return;
      disposed = true;
      port.removeEventListener("message", listener);
      stopListening();
      for (const controller of streams.values()) controller.abort();
      streams.clear();
    },
  };
}
