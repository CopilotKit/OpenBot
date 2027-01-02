import { queryOptions } from "@tanstack/react-query";
import { everyPage } from "@/lib/api/every-page";
import {
  announceComponents,
  callComponentFunction as callComponentFunctionApi,
  checkBotComponent,
  listBotComponents,
  listComponentFunctions,
  listComponents,
} from "@/lib/api/generated/components/components";
import type {
  Component,
  ComponentListViewParameter,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { revalidated } from "@/lib/api/revalidated";
import { ClientError } from "@/lib/client";
import { hinted } from "@/lib/live/hinted";
import { afterFirstContent, askedIn } from "@/lib/request-lanes";

/** The kind the API gives a component an admin wrote in Playground. */
export const PLAYGROUND_KIND = "playground";

/** A Playground component's source as an admin edits it. */
export type PlaygroundDraftSource = {
  html: string;
  css: string;
  jsFunctions: string;
  argumentSchema: Record<string, unknown>;
  sampleArguments: Record<string, unknown>;
};

/**
 * A component as the Admin surface sees it: its state, its versions and who is held back from it.
 *
 * Somebody who isn't an admin is sent the published components only, with nothing an admin governs:
 * for them the draft is the published description and the lists are empty.
 */
export type ComponentRecord = {
  name: string;
  title: string;
  /** chart, card and so on, or {@link PLAYGROUND_KIND} for one written in Playground. */
  kind: string;
  draftDescription: string;
  publishedDescription: string | null;
  published: boolean;
  publishedAt: string | null;
  updatedBy: string | null;
  updatedAt: string;
  hasUnpublishedChanges: boolean;
  /** The Bots held back from this. Every other Bot may answer with it. */
  withheldFrom: string[];
  /** The data functions this component may read. Empty means it draws only what the model hands it. */
  functions: string[];
  /** A Playground component's draft source, for an admin. Null otherwise. */
  draftSource: PlaygroundDraftSource | null;
  /** A published Playground component's source, which a conversation draws it from. Null otherwise. */
  source: {
    html: string;
    css: string;
    jsFunctions: string;
    argumentSchema: Record<string, unknown>;
    revision: number;
  } | null;
};

/** A component as a Bot holds it: the name to register, and what the model is told about it. */
export type GrantedComponent = {
  name: string;
  description: string;
};

/** A component written in Playground, as the playground edits it. */
export type PlaygroundRecord = {
  name: string;
  title: string;
  draftDescription: string;
  draftHtml: string;
  draftCss: string;
  draftJsFunctions: string;
  draftArgumentSchema: Record<string, unknown>;
  publishedHtml: string | null;
  publishedCss: string | null;
  publishedJsFunctions: string | null;
  publishedArgumentSchema: Record<string, unknown> | null;
  sampleArguments: Record<string, unknown>;
  revision: number;
  published: boolean;
  publishedAt: string | null;
  hasUnpublishedChanges: boolean;
};

/** What a Bot may actually draw with. The draft never appears here. */
export type PublishedPlayground = {
  name: string;
  /** What a person is shown it as, on its card and on a refusal, rather than its tool name. */
  title: string;
  html: string;
  css: string;
  jsFunctions: string;
  /** What the model fills in. A tool with no parameters is called with no arguments. */
  argumentSchema: Record<string, unknown>;
};

export const componentKeys = {
  all: ["components"] as const,
  list: () => ["components", "list"] as const,
  forAgent: (agentId: string) => ["components", "for-agent", agentId] as const,
  functions: (name: string) => ["components", "functions", name] as const,
  playground: () => ["components", "playground"] as const,
  published: () => ["components", "playground", "published"] as const,
};

/** One component in the shape the screens read. */
function componentRecord(component: Component): ComponentRecord {
  return {
    name: component.name,
    title: component.title,
    kind: component.kind,
    draftDescription:
      component.draft?.description ?? component.description ?? "",
    publishedDescription: component.description,
    published: component.published,
    publishedAt: component.publishedAt,
    updatedBy: component.updatedBy,
    updatedAt: component.updatedAt,
    hasUnpublishedChanges: component.hasUnpublishedChanges ?? false,
    withheldFrom: component.withheldFrom ?? [],
    functions: component.functions ?? [],
    draftSource: component.draft?.source ?? null,
    source: component.source,
  };
}

/**
 * Every component the caller may see, every page read, optionally of one kind, with as much of each
 * as `view` asks for (listComponents): `summary` leaves out every source and draft, `published` every
 * draft. A server from before `view` sends everything, which reads the same.
 *
 * Each page answers with an ETag, and is asked for again with it (`revalidated`): a page read again
 * unchanged comes back 304, with no body, and the page already held stands.
 */
async function everyComponent(
  signal: AbortSignal,
  options: { kind?: string; view?: ComponentListViewParameter } = {},
): Promise<Component[]> {
  return everyPage(async (cursor) => {
    const organization = organizationId();
    const params = {
      limit: 100,
      ...(options.kind === undefined ? {} : { kind: options.kind }),
      ...(options.view === undefined ? {} : { view: options.view }),
      ...(cursor === undefined ? {} : { cursor }),
    };
    const page = await revalidated(
      JSON.stringify(["components", organization, params]),
      (kept) =>
        listComponents(organization, params, {
          signal,
          fallback: "The components could not be loaded.",
          ...kept,
        }),
    );
    return { items: page.components, nextCursor: page.nextCursor };
  });
}

/**
 * Every component, as the components screens list them: no source and no draft, which none of them
 * draws (`summary`). Read again when the server says the components changed. After what a screen
 * shows (lib/request-lanes.ts): what one Bot may draw is its own read, `agentComponentsQueryOptions`.
 */
export function componentListQueryOptions() {
  return queryOptions(
    afterFirstContent({
      queryKey: componentKeys.list(),
      queryFn: async ({ signal }): Promise<ComponentRecord[]> =>
        (await everyComponent(signal, { view: "summary" })).map(
          componentRecord,
        ),
      ...hinted("components"),
    }),
  );
}

/**
 * What one Bot may answer with.
 *
 * Read again when the server says the components changed (`components`), so an open conversation
 * stops offering a revoked component, and when the tab is looked at again. It was read every five
 * seconds. Call-time checks still enforce the grant.
 */
export function agentComponentsQueryOptions(agentId: string | undefined) {
  return queryOptions({
    queryKey: componentKeys.forAgent(agentId ?? ""),
    enabled: Boolean(agentId),
    ...hinted("components"),
    // Refetched when the tab is looked at again, so a grant changed on another screen shows even from a
    // server that sends no hint. Answered 304 while nothing changed.
    refetchOnWindowFocus: true,
    queryFn: async ({ signal }): Promise<GrantedComponent[]> =>
      everyPage(async (cursor) => {
        const organization = organizationId();
        const params = {
          limit: 100,
          ...(cursor === undefined ? {} : { cursor }),
        };
        const page = await revalidated(
          JSON.stringify(["bot-components", organization, agentId, params]),
          (kept) =>
            listBotComponents(organization, agentId ?? "", params, {
              signal,
              fallback: "This Bot's components could not be loaded.",
              ...kept,
            }),
        );
        return { items: page.components, nextCursor: page.nextCursor };
      }),
  });
}

/** Announce the compiled gallery catalogue to the server; additive failures do not block UI use. */
export async function announceGallery(
  components: {
    name: string;
    title: string;
    kind: string;
    description: string;
  }[],
): Promise<string[]> {
  try {
    // After what a screen shows: nothing on it waits for this (lib/request-lanes.ts).
    const { added } = await askedIn("later", () =>
      announceComponents(
        organizationId(),
        { components },
        { "Idempotency-Key": idempotencyKey() },
      ),
    );
    return added;
  } catch {
    return [];
  }
}

/** A data function this build ships, as an administrator sees it for one component. */
export type DataFunctionSummary = {
  name: string;
  description: string;
  reads: string;
  /** Whether this component may read it. */
  granted: boolean;
};

/** The data functions this build ships, each with whether this component may read it. */
export function componentFunctionsQueryOptions(name: string) {
  return queryOptions({
    queryKey: componentKeys.functions(name),
    queryFn: async ({ signal }): Promise<DataFunctionSummary[]> =>
      everyPage(async (cursor) => {
        const page = await listComponentFunctions(
          organizationId(),
          name,
          { limit: 100, ...(cursor === undefined ? {} : { cursor }) },
          { signal, fallback: "The data functions could not be loaded." },
        );
        return { items: page.functions, nextCursor: page.nextCursor };
      }),
  });
}

/** Every component written in Playground, with its draft, as an admin edits them. */
export function playgroundListQueryOptions() {
  return queryOptions({
    queryKey: componentKeys.playground(),
    queryFn: async ({ signal }): Promise<PlaygroundRecord[]> =>
      (await everyComponent(signal, { kind: PLAYGROUND_KIND })).map(
        (component) => {
          const draft = component.draft?.source;
          return {
            name: component.name,
            title: component.title,
            draftDescription: component.draft?.description ?? "",
            draftHtml: draft?.html ?? "",
            draftCss: draft?.css ?? "",
            draftJsFunctions: draft?.jsFunctions ?? "",
            draftArgumentSchema: draft?.argumentSchema ?? {},
            publishedHtml: component.source?.html ?? null,
            publishedCss: component.source?.css ?? null,
            publishedJsFunctions: component.source?.jsFunctions ?? null,
            publishedArgumentSchema: component.source?.argumentSchema ?? null,
            sampleArguments: draft?.sampleArguments ?? {},
            revision: component.source?.revision ?? 0,
            published: component.published,
            publishedAt: component.publishedAt,
            hasUnpublishedChanges: component.hasUnpublishedChanges ?? false,
          };
        },
      ),
  });
}

/**
 * The published source, which is what a conversation renders from, and no drafts (`published`).
 *
 * Read again when the server says the components changed, so publishing takes effect in an open
 * conversation without a reload. It was read whole, drafts and all, every thirty seconds. It is not
 * what enforces anything: whether this Bot may use the component at all is the grant, which the
 * server is asked about separately and at call time.
 */
export function publishedPlaygroundQueryOptions() {
  return queryOptions({
    queryKey: componentKeys.published(),
    ...hinted("components"),
    queryFn: async ({ signal }): Promise<PublishedPlayground[]> =>
      (
        await everyComponent(signal, {
          kind: PLAYGROUND_KIND,
          view: "published",
        })
      ).flatMap((component) =>
        component.source
          ? [
              {
                name: component.name,
                title: component.title,
                html: component.source.html,
                css: component.source.css,
                jsFunctions: component.source.jsFunctions,
                argumentSchema: component.source.argumentSchema,
              },
            ]
          : [],
      ),
  });
}

/**
 * A component reading real data for itself.
 *
 * Data is fetched from the deployment after the server checks this component's data-function grant.
 * Failure to check the grant fails closed.
 */
export async function callComponentFunction(
  component: string,
  functionName: string,
  args: Record<string, unknown>,
  agentId: string,
): Promise<{
  allowed: boolean;
  data?: unknown;
  reason?: string;
}> {
  try {
    const result = await callComponentFunctionApi(
      organizationId(),
      agentId,
      component,
      { function: functionName, arguments: args },
      { "Idempotency-Key": idempotencyKey() },
    );
    return result.allowed
      ? { allowed: true, data: result.data }
      : { allowed: false, reason: result.reason ?? undefined };
  } catch (error) {
    return {
      allowed: false,
      reason:
        error instanceof ClientError
          ? error.message
          : "OpenBot couldn't be reached to read that data.",
    };
  }
}

/**
 * Ask the server whether this Bot may use this component right now; failures fail closed.
 *
 * `functions` are the data functions the component will read with these arguments. Naming them here
 * makes the verdict cover what the component will do rather than only its name.
 */
export async function decideComponent(
  name: string,
  agentId: string,
  functions: readonly string[] = [],
): Promise<{ allowed: boolean; reason?: string }> {
  try {
    const decision = await checkBotComponent(
      organizationId(),
      agentId,
      name,
      { functions: [...functions] },
      { "Idempotency-Key": idempotencyKey() },
    );
    return decision.allowed
      ? { allowed: true }
      : { allowed: false, reason: decision.reason ?? undefined };
  } catch (error) {
    return {
      allowed: false,
      reason:
        error instanceof ClientError
          ? "OpenBot couldn't be asked whether that component is allowed, so it wasn't shown."
          : "OpenBot couldn't be reached to check whether that component is allowed, so it wasn't shown.",
    };
  }
}
