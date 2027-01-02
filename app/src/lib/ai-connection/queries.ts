import {
  type QueryClient,
  queryOptions,
  useQuery,
} from "@tanstack/react-query";
import type {
  AiConnection,
  AiConnectionEntry,
  AiConnectionPage,
  AiConnectionProvider,
  PersonalAiConnection,
} from "@/lib/api/generated/model";
import {
  getAiConnection,
  getPersonalAiConnection,
  listAiConnections,
  listPersonalAiConnections,
} from "@/lib/api/generated/models/models";
import { organizationId } from "@/lib/api/request";
import { asksOrganization } from "@/lib/auth/held-out";
import { ClientError } from "@/lib/client";
import { invokeDesktop } from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";
import { unavailableSaid } from "@/lib/load-failure";
import { KEPT_WHILE_OPEN } from "@/lib/route-data";
import { readSettled } from "@/lib/settled-read";

/**
 * How OpenBot reaches its AI provider (getAiConnection), and whether the Desktop window this page
 * may be in can change it in place. And a person's own AI connection (getPersonalAiConnection),
 * which on OpenBot Cloud each person brings for themselves.
 */
export type { AiConnection, AiConnectionEntry, PersonalAiConnection };

/** Whose AI connections: the organization's (admins), or the signed-in person's own (OpenBot Cloud). */
export type ConnectionScope = "organization" | "personal";

/** Every AI connection in one scope, and the providers the server signs in to for it itself. */
export type AiConnections = {
  connections: AiConnectionEntry[];
  signIns: AiConnectionProvider[];
};

export const aiConnectionKeys = {
  all: ["ai-connection"] as const,
  current: ["ai-connection", "current"] as const,
  personal: ["ai-connection", "personal"] as const,
  list: (scope: ConnectionScope) => ["ai-connection", "list", scope] as const,
  /** The person's answer in another of their organizations, named by its id. */
  personalIn: (organizationId: string) =>
    ["ai-connection", "personal", "in", organizationId] as const,
  // Not under `all`: what Desktop can do does not change when the connection does.
  desktop: ["ai-connection-desktop"] as const,
};

/**
 * The organization's AI connection. Never a key. Null from an OpenBot older than this operation
 * (404), where Settings keeps the Desktop row it had before.
 */
export function aiConnectionQueryOptions() {
  return queryOptions({
    queryKey: aiConnectionKeys.current,
    queryFn: async ({ signal }): Promise<AiConnection | null> => {
      try {
        return await getAiConnection(organizationId(), {
          signal,
          fallback: "Couldn't load the AI connection",
        });
      } catch (error) {
        if (error instanceof ClientError && error.status === 404) return null;
        throw error;
      }
    },
  });
}

async function everyConnection(
  scope: ConnectionScope,
  signal: AbortSignal,
): Promise<AiConnections> {
  const connections: AiConnectionEntry[] = [];
  const seen = new Set<string>();
  let signIns: AiConnectionProvider[] = [];
  let cursor: string | undefined;
  do {
    const params = { limit: 100, ...(cursor ? { cursor } : {}) };
    const options = {
      signal,
      fallback:
        scope === "organization"
          ? "Couldn't load the AI connections."
          : "Couldn't load your AI connections.",
    };
    const page: AiConnectionPage =
      scope === "organization"
        ? await listAiConnections(organizationId(), params, options)
        : await listPersonalAiConnections(
            organizationId(),
            "me",
            params,
            options,
          );
    connections.push(...page.connections);
    signIns = page.signIns;
    if (cursor) seen.add(cursor);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && !seen.has(cursor));
  return { connections, signIns };
}

/**
 * Every AI connection in a scope, every page read. Never a key. Null from an OpenBot older than
 * several connections (404), or where a person can't have their own (409), where Settings draws
 * the single connection it drew before.
 */
export function aiConnectionsQueryOptions(scope: ConnectionScope) {
  return queryOptions({
    queryKey: aiConnectionKeys.list(scope),
    queryFn: async ({ signal }): Promise<AiConnections | null> => {
      try {
        return await everyConnection(scope, signal);
      } catch (error) {
        if (
          error instanceof ClientError &&
          (error.status === 404 || error.status === 409)
        )
          return null;
        throw error;
      }
    },
  });
}

/**
 * The person's own AI connection, and which AI their runs use. Never a key. Null from an OpenBot
 * older than this operation (404), which reads as "nothing to connect": only OpenBot Cloud requires
 * one, and it answers.
 */
export function personalAiConnectionQueryOptions() {
  return queryOptions({
    queryKey: aiConnectionKeys.personal,
    // The gate decides on it at every move, so it is never dropped and asked for again (route-data.ts).
    gcTime: KEPT_WHILE_OPEN,
    queryFn: async ({ signal }): Promise<PersonalAiConnection | null> => {
      try {
        return await getPersonalAiConnection(organizationId(), "me", {
          signal,
          fallback: "Couldn't load your AI connection.",
        });
      } catch (error) {
        if (error instanceof ClientError && error.status === 404) return null;
        throw error;
      }
    },
  });
}

/**
 * A person's own AI connections (OpenBot Cloud), as every screen that lists them draws them:
 * Settings → AI providers, Admin → AI providers, onboarding's AI step and its recap. Every one of
 * them, the default first, as listPersonalAiConnections lists them. Never the one connection
 * getPersonalAiConnection answers with alone: that is only the one a run with no pick uses. On an
 * OpenBot older than the list (null), that one, where it names a provider.
 *
 * FOUND 1 JAN 2027: Admin → AI providers drew that one connection, so a person with a Claude plan
 * and a ChatGPT plan saw only the Claude plan there while Settings listed both.
 *
 * A missing connection is none: the API always sends one (provider null when there is none), but
 * a released app meets whatever an older server sends, and a read here throwing blanks every
 * screen above (onboarding's AI step lost its buttons that way).
 */
export function ownAiConnections(
  personal: PersonalAiConnection | null | undefined,
  list: AiConnections | null | undefined,
): (AiConnectionEntry | AiConnection)[] {
  if (list) return list.connections.filter((entry) => entry?.provider != null);
  const one = personal?.connection;
  return one?.provider != null ? [one] : [];
}

/** What `useOwnAiConnections` answers once both reads are in. */
export type OwnAiConnections = {
  /** Which AI the person's runs use, and whether they may have their own. */
  personal: PersonalAiConnection;
  /** Their own list, as the server reads it; null from an OpenBot older than several connections. */
  list: AiConnections | null;
  /** Every connection of their own to draw (`ownAiConnections`). */
  connections: (AiConnectionEntry | AiConnection)[];
};

/**
 * A person's own AI connections, read once for every screen that lists them (`ownAiConnections`).
 * Undefined until both reads are in. Null where the person can't have their own AI (anywhere but
 * OpenBot Cloud), or it couldn't be read. A list that fails reads as a server older than it.
 */
export function useOwnAiConnections(): OwnAiConnections | null | undefined {
  const personal = useQuery(personalAiConnectionQueryOptions());
  const available = personal.data?.available === true;
  const list = useQuery({
    ...aiConnectionsQueryOptions("personal"),
    enabled: available,
  });
  if (!readSettled(personal)) return undefined;
  if (!personal.data || !available) return null;
  if (!readSettled(list)) return undefined;
  const own = list.data ?? null;
  return {
    personal: personal.data,
    list: own,
    connections: ownAiConnections(personal.data, own),
  };
}

/**
 * The person's AI connection in another organization of theirs, asked at that organization's own
 * address, so the session stays where it is. Connect your AI offers to work in an organization only
 * when this says it has an AI for everyone (`organization.ready`). Null from an OpenBot older than
 * this operation (404), as above.
 */
export function personalAiConnectionInQueryOptions(organizationId: string) {
  return queryOptions({
    queryKey: aiConnectionKeys.personalIn(organizationId),
    queryFn: async ({ signal }): Promise<PersonalAiConnection | null> => {
      try {
        return await getPersonalAiConnection(organizationId, "me", {
          signal,
          fallback: "Couldn't load your AI connection.",
        });
      } catch (error) {
        if (error instanceof ClientError && error.status === 404) return null;
        throw error;
      }
    },
    ...asksOrganization(organizationId),
  });
}

/**
 * Whether the person has to connect their own AI before they use OpenBot: the server requires one
 * (OpenBot Cloud) and their runs have none, neither theirs nor the organization's. The server's two
 * verdicts, never recomputed from the connection itself.
 */
export function needsAiConnection(
  personal: PersonalAiConnection | null | undefined,
): boolean {
  return personal?.required === true && personal.uses === "none";
}

/**
 * The same question, for a route's gate. A server that can't answer is read as "not required": a
 * self-hosted OpenBot and an older one never require it, and OpenBot Cloud refuses the run itself
 * with a sentence the chat turns into a way to connect.
 *
 * Except a hold: OpenBot moving the organization, or its database out of reach for a moment (503
 * with its sentence and Retry-After, lib/load-failure.tsx). That says nothing either way, and read as
 * "not required" it sent somebody on Connect your AI out of onboarding and into the app. It is thrown
 * on, so the page says the hold calmly ("Back in a moment") and goes on by itself once OpenBot
 * answers.
 *
 * The cached answer, as long as nothing has said it is out of date. A write that changed the
 * person's AI without answering with this (connecting or removing one of several, the
 * organization's) reads it again behind the screen and goes on at once (mutations.ts): until that
 * read is in, the gate waits for it, never deciding from the answer before the write. A read again
 * that fails decides from what was cached, as the gate always did.
 */
export async function aiConnectionRequired(
  queryClient: QueryClient,
): Promise<boolean> {
  const options = personalAiConnectionQueryOptions();
  try {
    return needsAiConnection(
      await queryClient.fetchQuery({
        ...options,
        // Never out of date by age, only when a write said so (invalidated).
        staleTime: Number.POSITIVE_INFINITY,
      }),
    );
  } catch (error) {
    if (unavailableSaid(error) !== undefined) throw error;
    const cached = queryClient.getQueryData(options.queryKey);
    return cached === undefined ? false : needsAiConnection(cached);
  }
}

/**
 * Whether this page is in an OpenBot Desktop that changes the AI connection in place: one that
 * answers `ai_providers`, as every Desktop with `prepare_ai_connection` does. False in a plain
 * browser, true or false in Desktop by what it answers. An older Desktop refuses the command, and
 * Settings keeps its stop-and-setup Change there.
 */
export type DesktopAiSupport = "browser" | "in-place" | "older";

export function desktopAiSupportQueryOptions() {
  return queryOptions({
    queryKey: aiConnectionKeys.desktop,
    // no request: OpenBot Desktop's own answer, asked of the app, not of a server.
    queryFn: async (): Promise<DesktopAiSupport> => {
      if (!desktopShell()) return "browser";
      try {
        await invokeDesktop("ai_providers");
        return "in-place";
      } catch {
        return "older";
      }
    },
    staleTime: Number.POSITIVE_INFINITY,
  });
}
