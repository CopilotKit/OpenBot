import {
  OpenGenerativeUIActivityRenderer,
  useFrontendTool,
} from "@copilotkit/react-core/v2";
import { NOT_SHOWN, NOT_SHOWN_TAIL } from "@openbot/shared/component-markers";
import {
  answeredTooEarly,
  drawnTooEarlyAnswer,
} from "@openbot/shared/tool-steps";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import * as z from "zod";
import { ToolLine } from "@/components/channels/tool-line";
import { RefusedCard } from "@/components/gallery/refused";
import {
  agentComponentsQueryOptions,
  decideComponent,
  type PublishedPlayground,
  publishedPlaygroundQueryOptions,
} from "@/lib/components/queries";
import {
  type ToolCallContext,
  useBotOfCall,
  useDeclaredBotId,
} from "@/lib/copilot/active-bot";
import { heldComponent, useOfferedTo } from "@/lib/copilot/bot-offer";
import {
  cardState,
  createGrantStore,
  type GrantStore,
  grantsFrom,
} from "@/lib/copilot/grant-store";
import { drawnTooEarlyIn } from "@/lib/copilot/tool-steps";
import { toolResultText } from "@/lib/plugins/tool-result";

/**
 * Browser-authored components use the same component grants as compiled gallery components, but
 * render published runtime markup in the SDK sandbox.
 *
 * REGISTERED ONCE FOR THE WHOLE APP, AND THE SDK KEEPS THE FIRST RENDER. These mount with the
 * provider, on whatever page the app opened on, and `useFrontendTool` registers a tool's renderer
 * when it mounts and never again unless its `deps` change. The renderer used to close over whether
 * the Bot on screen held the component. The published list arrives before any conversation has
 * declared its Bot, and always before that Bot's grants, so the renderer registered was the one that
 * said "not available to this Bot", and it stayed: a component published in the Playground was
 * refused in every conversation, while the server listed it for the Bot and allowed the call. Now
 * the renderer is made once per published source and reads the grants from a store, as the
 * gallery's cards do (`grant-store.ts`), so grants arriving re-render the card in place.
 */
export function SandboxedTools() {
  // The grants of the Bot on screen, for the cards drawn in its conversation. Fetched only once a
  // surface has declared its Bot; the placeholder is not one the server knows, and asking would 404
  // on every poll.
  const declared = useDeclaredBotId();
  const { data: published } = useQuery(publishedPlaygroundQueryOptions());
  const grantsQuery = useQuery(agentComponentsQueryOptions(declared));
  const granted = grantsQuery.data;
  // Each one offered to the run of a Bot holding it, never by what the screen shows; see
  // `bot-offer.ts`.
  const offered = useMemo(
    () =>
      Object.fromEntries(
        (published ?? []).map((component) => [component.name, heldComponent]),
      ),
    [published],
  );
  useOfferedTo(offered);

  // One store per mount; every card reads its grants and its call's refusal from here.
  const [store] = useState(createGrantStore);
  useEffect(() => {
    store.set({
      grants: grantsFrom({
        data: granted,
        isError: grantsQuery.isError,
        enabled: declared !== undefined,
      }),
    });
  }, [store, granted, grantsQuery.isError, declared]);

  return (
    <>
      {(published ?? []).map((component) => (
        <SandboxedTool
          component={component}
          key={component.name}
          store={store}
        />
      ))}
    </>
  );
}

/** Convert an author's JSON Schema to SDK parameters; unreadable schemas fall back to catchall. */
function parametersFor(schema: Record<string, unknown>) {
  try {
    const converted = z.fromJSONSchema(schema as never);
    if (converted instanceof z.ZodObject) return converted;
  } catch {
    // Unreadable author schemas fall back to permissive arguments and server-side checks.
  }
  return z.object({}).catchall(z.unknown());
}

function SandboxedTool({
  component,
  store,
}: {
  component: PublishedPlayground;
  store: GrantStore;
}) {
  const botOf = useBotOfCall();
  /*
   * Made again only when the published source changes, which is also when the SDK is told to take
   * the tool again (the `deps` below): it keeps whatever it was first given otherwise, and a card
   * drawn from the source before a republish would stay. The query keeps the source's identity while
   * it is unchanged, so grants arriving never rebuild a card.
   */
  const render = useMemo(
    () => makeSandboxedRender(component, store),
    [component, store],
  );
  const parameters = useMemo(
    () => parametersFor(component.argumentSchema),
    [component.argumentSchema],
  );

  useFrontendTool(
    {
      name: component.name,
      // A run is told its own Bot's words for it (`heldComponent` in `bot-offer.ts`), never these.
      description: `A component authored in this deployment: ${component.title}.`,
      parameters,
      handler: async (_args: unknown, context: ToolCallContext = {}) => {
        // Asked for in the same step as another kind of call: not drawn. See `shared/tool-steps.ts`.
        if (drawnTooEarlyIn(context?.agent?.messages, context?.toolCall?.id))
          return drawnTooEarlyAnswer(component.name);
        // The Bot that drew it, not the one on screen; see `botOfCall`.
        const decision = await decideComponent(
          component.name,
          botOf(context?.agent),
        );
        if (!decision.allowed) {
          const reason =
            decision.reason ?? "That component is not allowed here.";
          const id = context?.toolCall?.id;
          if (id) {
            store.set({
              refusals: new Map(store.get().refusals).set(id, reason),
            });
          }
          // Led with the same words the card shows, so the card is the refusal after a reload too.
          return `${NOT_SHOWN}${component.title}. ${reason}${NOT_SHOWN_TAIL}`;
        }
        return "It is now on screen for the person.";
      },
      render,
    },
    [render, parameters],
  );

  return null;
}

/**
 * The card a call of a published component draws. Reads the grants from the store, so it re-renders
 * when they arrive instead of being drawn with what was known when it was made. Exported for its
 * tests.
 */
export function makeSandboxedRender(
  component: PublishedPlayground,
  store: GrantStore,
) {
  // biome-ignore lint/correctness/noComponentHookFactories: made once per published component and handed to the SDK as the card's type.
  return function SandboxedRender(props: {
    args?: Record<string, unknown>;
    result?: string;
    status?: string;
    // `toolCallId`, flat: a renderer's props carry the id this way, and the handler's
    // `context.toolCall.id` is the other shape. Reading that one here never found a refusal.
    toolCallId?: string;
  }) {
    const snapshot = useSyncExternalStore(
      store.subscribe,
      store.get,
      store.get,
    );
    // Asked for too early, so never drawn. See `shared/tool-steps.ts`.
    if (answeredTooEarly(props.result)) return null;
    /*
     * A stored refusal: the in-memory one is gone once the page reloads, and the result is what
     * survives, so a call that drew nothing is drawn as the refusal it was.
     */
    // Read as text whatever it arrived as: a connected Bot's result can be a list of parts.
    const stored = toolResultText(props.result);
    if (stored?.startsWith(NOT_SHOWN)) {
      const lead = `${NOT_SHOWN}${component.title}. `;
      const reason = (
        stored.startsWith(lead)
          ? stored.slice(lead.length)
          : stored.slice(NOT_SHOWN.length)
      ).replace(NOT_SHOWN_TAIL, "");
      return <RefusedCard reason={reason} title={component.title} />;
    }
    // A refusal at call time, or the Bot's grants saying it does not hold this. Unknown draws.
    const state = cardState(
      snapshot,
      component.name,
      component.title,
      props.toolCallId,
    );
    if (typeof state === "object") {
      return <RefusedCard reason={state.refused} title={component.title} />;
    }

    // Wait for complete arguments because sandbox source is injected once per keyed instance.
    if (props.status !== "complete") {
      return <ToolLine label="Drawing" detail={component.title} running />;
    }

    return (
      <div className="my-2" data-component={component.name}>
        <OpenGenerativeUIActivityRenderer
          activityType="open-generative-ui"
          agent={null}
          content={{
            css: component.css,
            cssComplete: true,
            html: [component.html],
            htmlComplete: true,
            jsFunctions: `window.__args = ${JSON.stringify(props.args ?? {})};\n${component.jsFunctions}`,
            jsFunctionsComplete: true,
            generating: false,
          }}
          key={JSON.stringify(props.args ?? {})}
          message={null}
        />
      </div>
    );
  };
}
