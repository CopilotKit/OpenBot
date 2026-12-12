import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  allowBotComponent,
  deleteComponent,
  grantComponentFunction,
  publishComponent,
  replaceComponentDraft,
  revokeComponentFunction,
  unpublishComponent,
  withholdBotComponent,
} from "@/lib/api/generated/components/components";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import { optimistically } from "@/lib/optimistic";
import { type ComponentRecord, componentKeys } from "./queries";

/**
 * Writes against a component's governance: publication, per-Bot grants, per-function grants, the
 * draft, and a Playground component's source.
 *
 * Every one of these is a decision the server records and may refuse. A switch shows the pressed
 * value from the frame it is pressed in and goes back when the server refuses (`optimistically`);
 * either way every read of components is read again behind the screen once the last write is
 * settled, so what the server decided replaces the guess. Nothing waits for that read.
 */

/** The sentence for every write here, for the rare case the server sends none of its own. */
const FALLBACK = "Component operation failed";

/** Server-derived fields are read again behind the screen, never waited for. */
function refreshComponents(queryClient: QueryClient) {
  inBackground(queryClient.invalidateQueries({ queryKey: componentKeys.all }));
}

/**
 * Every switch on a component's governance, so the refetch after them waits for the last, and a
 * screen can tell which switch has a write out (`useMutationState`).
 */
export const componentWriteKey = [...componentKeys.all, "write"] as const;

/** One component on the list, changed as the press says. */
const onList = <Variables extends { name: string }>(
  queryClient: QueryClient,
  change: (component: ComponentRecord, variables: Variables) => ComponentRecord,
) =>
  optimistically<Variables, ComponentRecord[]>(queryClient, {
    mutationKey: componentWriteKey,
    queryKey: componentKeys.list(),
    apply: (components, variables) =>
      components.map((component) =>
        component.name === variables.name
          ? change(component, variables)
          : component,
      ),
    refresh: [componentKeys.all],
  });

/** A list with `item` in it or out of it. */
const withOrWithout = (list: string[], item: string, present: boolean) =>
  present
    ? list.includes(item)
      ? list
      : [...list, item]
    : list.filter((one) => one !== item);

const key = () => ({ "Idempotency-Key": idempotencyKey() });

/**
 * Whether one Bot may answer with a component.
 *
 * Allowing it and holding it back are the two answers; there is no third state to send.
 */
export function setComponentGrantMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      name: string;
      agentId: string;
      granted: boolean;
    }) => {
      await (variables.granted ? allowBotComponent : withholdBotComponent)(
        organizationId(),
        variables.agentId,
        variables.name,
        key(),
        { fallback: FALLBACK },
      );
    },
    ...onList(
      queryClient,
      (
        component,
        variables: { name: string; agentId: string; granted: boolean },
      ) => ({
        ...component,
        withheldFrom: withOrWithout(
          component.withheldFrom,
          variables.agentId,
          !variables.granted,
        ),
      }),
    ),
  });
}

/** Whether a component may read one deployment data function. */
export function setComponentFunctionMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      name: string;
      functionName: string;
      granted: boolean;
    }) => {
      await (variables.granted
        ? grantComponentFunction
        : revokeComponentFunction)(
        organizationId(),
        variables.name,
        variables.functionName,
        key(),
        { fallback: FALLBACK },
      );
    },
    ...onList(
      queryClient,
      (
        component,
        variables: { name: string; functionName: string; granted: boolean },
      ) => ({
        ...component,
        functions: withOrWithout(
          component.functions,
          variables.functionName,
          variables.granted,
        ),
      }),
    ),
  });
}

/** Whether any Bot is told the component exists. */
export function setComponentPublishedMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { name: string; published: boolean }) => {
      await (variables.published ? publishComponent : unpublishComponent)(
        organizationId(),
        variables.name,
        key(),
        { fallback: FALLBACK },
      );
    },
    ...onList(
      queryClient,
      (component, variables: { name: string; published: boolean }) => ({
        ...component,
        published: variables.published,
      }),
    ),
  });
}

/**
 * The description the model will read once it is published. Saving it changes nothing a Bot can see
 * until publication, which is why it is a separate write.
 *
 * A Playground component's draft is its title, description and source together, so its title and
 * source go with the new description, as they stand.
 */
export function saveComponentDraftMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      component: Pick<ComponentRecord, "name" | "title" | "draftSource">;
      description: string;
    }) => {
      const { component, description } = variables;
      await replaceComponentDraft(
        organizationId(),
        component.name,
        component.draftSource
          ? {
              title: component.title,
              description,
              source: component.draftSource,
            }
          : { description },
        key(),
        { fallback: FALLBACK },
      );
    },
    // The row says the saved description at once, and goes back to the stored one on a refusal.
    ...optimistically<
      {
        component: Pick<ComponentRecord, "name">;
        description: string;
      },
      ComponentRecord[]
    >(queryClient, {
      mutationKey: componentWriteKey,
      queryKey: componentKeys.list(),
      apply: (components, { component, description }) =>
        components.map((one) =>
          one.name === component.name
            ? { ...one, draftDescription: description }
            : one,
        ),
      refresh: [componentKeys.all],
    }),
  });
}

/**
 * A component written in Playground, as the playground sends it.
 *
 * `argumentSchema` and `sampleArguments` arrive parsed. The playground holds them as text while
 * somebody is typing, and text that does not parse is not a draft the server should be asked to
 * store — so parsing is the editor's job and this is what survives it.
 */
export type PlaygroundDraftInput = {
  slug: string;
  title: string;
  description: string;
  html: string;
  css: string;
  jsFunctions: string;
  argumentSchema: Record<string, unknown>;
  sampleArguments: Record<string, unknown>;
};

const PLAYGROUND_FALLBACK = "That did not work.";

/** The name the server knows a Playground component by. */
export function playgroundName(slug: string): string {
  return `custom_${slug}`;
}

/** Save the draft on screen, which makes the component the first time it is saved. */
async function savePlaygroundDraft(input: PlaygroundDraftInput) {
  await replaceComponentDraft(
    organizationId(),
    playgroundName(input.slug),
    {
      title: input.title,
      description: input.description,
      source: {
        html: input.html,
        css: input.css,
        jsFunctions: input.jsFunctions,
        argumentSchema: input.argumentSchema,
        sampleArguments: input.sampleArguments,
      },
    },
    key(),
    { fallback: PLAYGROUND_FALLBACK },
  );
}

export function savePlaygroundDraftMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: savePlaygroundDraft,
    onSuccess: () => refreshComponents(queryClient),
  });
}

/**
 * Publish what is on screen.
 *
 * Saves first, in the same mutation, because publishing acts on the stored draft rather than on the
 * editors. Two calls rather than one, so a save that fails stops the publish — publishing a draft
 * the server never received would put something on screen that nobody wrote.
 */
export function publishPlaygroundMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: PlaygroundDraftInput) => {
      await savePlaygroundDraft(input);
      await publishComponent(
        organizationId(),
        playgroundName(input.slug),
        key(),
        { fallback: PLAYGROUND_FALLBACK },
      );
    },
    onSuccess: () => refreshComponents(queryClient),
  });
}

export function deletePlaygroundComponentMutationOptions(
  queryClient: QueryClient,
) {
  return mutationOptions({
    mutationFn: async (name: string) => {
      await deleteComponent(organizationId(), name, key(), {
        fallback: PLAYGROUND_FALLBACK,
      });
    },
    onSuccess: () => refreshComponents(queryClient),
  });
}
