import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import {
  allowBotComponent,
  deleteComponent,
  grantComponentFunction,
  publishComponent,
  replaceComponentDraft,
  revokeComponentFunction,
  unpublishComponent,
  updateComponentDraft,
  withholdBotComponent,
} from "@/lib/api/generated/components/components";
import type { ComponentDraftChange } from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { changedFields } from "@/lib/changed-fields";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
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

/** Whether the server keeps every part of a draft a change leaves out (`partialComponentDraftChanges`). */
function takesDraftChanges(queryClient: QueryClient): boolean {
  return (
    queryClient.getQueryData(deploymentCapabilitiesQueryOptions().queryKey)
      ?.partialComponentDraftChanges === true
  );
}

/**
 * The description the model will read once it is published. Saving it changes nothing a Bot can see
 * until publication, which is why it is a separate write.
 *
 * Only the description is sent. A Playground component's title and source, as this page read them,
 * would write back over a title or source saved in Playground since (a lost update); the server
 * keeps every part a change leaves out, as Google's update mask, GitHub's PATCH and Notion's page
 * update do. Only a server that doesn't say `partialComponentDraftChanges`, which needs a Playground
 * component's whole draft, gets its title and source as last read, as every save was sent before.
 */
export function saveComponentDraftMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      component: Pick<ComponentRecord, "name" | "title" | "draftSource">;
      description: string;
    }) => {
      const { component, description } = variables;
      if (takesDraftChanges(queryClient)) {
        await updateComponentDraft(
          organizationId(),
          component.name,
          { description },
          key(),
          { fallback: FALLBACK },
        );
        return;
      }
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

/**
 * What the playground saves: the draft on screen and, for a component already saved under that
 * name, the draft as the editor opened it (or as it stood after its last save).
 */
export type PlaygroundSave = {
  input: PlaygroundDraftInput;
  opened?: PlaygroundDraftInput | null;
};

/** A draft as the API holds it: its title, its description, and its source as one document. */
function draftOf(input: PlaygroundDraftInput) {
  return {
    title: input.title,
    description: input.description,
    source: {
      html: input.html,
      css: input.css,
      jsFunctions: input.jsFunctions,
      argumentSchema: input.argumentSchema,
      sampleArguments: input.sampleArguments,
    },
  };
}

/**
 * What changed between the draft the editor opened and the one on screen: the title, the
 * description, and the source whole when any part of it changed, since it is one document an admin
 * edits together (changed-fields.ts).
 */
export function playgroundChange(
  opened: PlaygroundDraftInput,
  now: PlaygroundDraftInput,
): ComponentDraftChange {
  return changedFields(draftOf(opened), draftOf(now)) as ComponentDraftChange;
}

/**
 * Save the draft on screen, which makes the component the first time it is saved.
 *
 * A component the editor opened sends only what changed since (`playgroundChange`), never a title or
 * source as the editor read them, which another tab or admin may have saved over since: sent back,
 * the old copy would undo theirs (a lost update). The server keeps every part a change leaves out.
 * A new name, or a server that doesn't say `partialComponentDraftChanges`, gets the whole draft, as
 * every save was sent before.
 */
async function savePlaygroundDraft(
  queryClient: QueryClient,
  { input, opened }: PlaygroundSave,
) {
  const name = playgroundName(input.slug);
  if (opened && opened.slug === input.slug && takesDraftChanges(queryClient)) {
    const change = playgroundChange(opened, input);
    // Nothing changed since it was opened or last saved: there is nothing to send.
    if (Object.keys(change).length === 0) return;
    await updateComponentDraft(organizationId(), name, change, key(), {
      fallback: PLAYGROUND_FALLBACK,
    });
    return;
  }
  await replaceComponentDraft(organizationId(), name, draftOf(input), key(), {
    fallback: PLAYGROUND_FALLBACK,
  });
}

export function savePlaygroundDraftMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (save: PlaygroundSave) =>
      savePlaygroundDraft(queryClient, save),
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
    mutationFn: async (save: PlaygroundSave) => {
      await savePlaygroundDraft(queryClient, save);
      await publishComponent(
        organizationId(),
        playgroundName(save.input.slug),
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
