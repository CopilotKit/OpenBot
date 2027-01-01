import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import type { KeptPick } from "@/components/channels/composer/use-draft-picks";
import { toast } from "@/components/ui/toast";
import { type AgentProfile, agentQueryOptions } from "@/lib/agents/queries";
import { takesNoModelChoice } from "@/lib/bot-agents/queries";
import { failureToastType } from "@/lib/load-failure";
import { queryClient } from "@/query-client";
import { canChoose, everyModel } from "./connections";
import {
  type ModelPick,
  offeredBotDefault,
  requestFor,
  shownPick,
} from "./effort";
import { setConversationModelMutationOptions } from "./mutations";
import {
  type ConversationModel,
  type ConversationModelInput,
  conversationModelQueryOptions,
  type ModelCatalogue,
  type ModelExposure,
  modelCatalogueQueryOptions,
  type PickerFor,
} from "./queries";

const SAVE_FAILED_TOAST = "conversation-model-save";

/**
 * The models a picker offers, for its conversation or the Bot chosen before it exists: every
 * picker of what a Bot runs on reads its list here (`modelCatalogueQueryOptions`), so Bot Admin's
 * narrowing holds in each alike. While a newly chosen Bot's list is read, the picker keeps the list
 * it had rather than vanishing.
 */
export function usePickerCatalogue(picker: PickerFor, enabled = true) {
  return useQuery({
    ...modelCatalogueQueryOptions(picker),
    enabled,
    placeholderData: keepPreviousData,
  });
}

/**
 * What the composer says when the model a person picked for a conversation stopped being offered
 * while they were in it. In a team an admin decides what is offered, so it is no longer allowed; on
 * one person's own machine the provider stopped listing it.
 */
export function withdrawnModelNotice(
  picked: string,
  now: string,
  exposure: ModelExposure,
): string {
  const gone = exposure === "allowed" ? "isn't allowed" : "isn't available";
  return `${picked} ${gone} any more, so this conversation now uses ${now}. Pick another model to change it.`;
}

/**
 * What the composer says when the model a person chose here hasn't been proven to work with this
 * Bot (shared/model-lock.ts): the provider would turn down every message, so runs use the default
 * until a check proves it.
 */
export function unverifiedModelNotice(picked: string, now: string): string {
  return `${picked} doesn't work with this Bot yet, so this conversation uses ${now}. Pick another model to change it.`;
}

/**
 * The pick as the picker shows it: on the model the conversation moved to after its own model
 * declined a message (`fallback`), while it stays there.
 *
 * Claude Code keeps its fallback model for the rest of the session once a refusal forces it, and the
 * way back is to pick a model with `/model`
 * (https://code.claude.com/docs/en/model-config#automatic-model-fallback). OpenBot's server keeps it
 * for the rest of the conversation the same way, so the picker shows the model the next message
 * really uses, and picking any model, the one that declined included, is a change that puts the
 * conversation back on it. A fallback model the list doesn't offer is shown as the pick was.
 */
export function onFallback(
  saved: ConversationModel | undefined,
  catalogue: ModelCatalogue | undefined,
): ConversationModel | undefined {
  const to = saved?.fallback?.to;
  if (!saved || !to || !catalogue) return saved;
  const bare = (id: string) => id.split("/").at(-1) ?? id;
  const offered = everyModel(catalogue).find(
    (option) => option.id === to || bare(option.id) === bare(to),
  );
  return offered ? { ...saved, model: offered.id } : saved;
}

/**
 * The model and thinking effort one conversation runs on, as its picker shows them, and the way
 * to change them.
 *
 * The pick is the server's: saved per person and conversation, and read there when each run starts.
 * The browser never names a model or an effort on a run, so what this shows is what the next
 * message uses. While a save is in flight the picker shows the new pick and is held still, so a
 * second change cannot race the first.
 *
 * A PICK THAT STOPS BEING OFFERED IS SAID, NEVER SWAPPED SILENTLY. An admin can take the picked
 * model off the allowlist while the conversation is open. The server then runs the next message on
 * the default and keeps the pick for when the model is offered again. So each send asks the server
 * again, beside the message, what the conversation runs on, which also brings the picker in line, and when the
 * person's own pick has turned into the default without them choosing it, and the model is no
 * longer offered, `notice` says so in the composer. It goes when the person picks a model, or when
 * the model is offered again.
 */
export function useConversationModel(
  channelId: string,
  catalogue: ModelCatalogue | undefined,
) {
  const choosable = canChoose(catalogue);
  const saved = useQuery({
    ...conversationModelQueryOptions(channelId),
    enabled: choosable,
  });
  const botDefault = offeredBotDefault(saved.data?.defaultModel, catalogue);
  const save = useMutation(setConversationModelMutationOptions(queryClient));
  const pendingSave = useRef<Promise<ConversationModel> | null>(null);
  const picked = save.isPending
    ? save.variables.pick
    : onFallback(saved.data, catalogue);

  const [withdrawn, setWithdrawn] = useState<{
    channelId: string;
    model: string;
    notice: string;
  } | null>(null);
  /** The model the person last knew this conversation to run on: null for the default. */
  const known = useRef<{ channelId: string; model: string | null } | null>(
    null,
  );
  /** Every model's label seen here, so one dropped from the list is still named by its label. */
  const labels = useRef(new Map<string, string>());
  for (const option of everyModel(catalogue))
    labels.current.set(option.id, option.label);

  /**
   * Hear what the server says the conversation runs on now. A pick that became the default is only
   * withdrawn when the model is no longer offered: the same person may have picked the default in
   * another tab, which says nothing.
   */
  const hear = (data: ConversationModel): Promise<void> => {
    const before =
      known.current?.channelId === channelId ? known.current.model : undefined;
    known.current = { channelId, model: data.model };
    if (data.model !== null) {
      setWithdrawn(null);
      // Offered again since the list here was read: read it again, so the picker shows it.
      if (catalogue && !everyModel(catalogue).some((m) => m.id === data.model))
        return queryClient
          .invalidateQueries({
            queryKey: modelCatalogueQueryOptions().queryKey,
          })
          .catch(() => undefined);
      return Promise.resolve();
    }
    if (!before) return Promise.resolve();
    return (
      queryClient
        // This conversation's list, as its picker reads it: a model its Bot stopped allowing is said.
        .fetchQuery({
          ...modelCatalogueQueryOptions({ conversationId: channelId }),
          staleTime: 0,
        })
        .then((fresh) => {
          if (everyModel(fresh).some((option) => option.id === before)) return;
          const defaultModel =
            offeredBotDefault(data.defaultModel, fresh)?.model ?? fresh.default;
          const now =
            fresh.models.find((option) => option.id === defaultModel)?.label ??
            defaultModel;
          setWithdrawn({
            channelId,
            model: before,
            notice: withdrawnModelNotice(
              labels.current.get(before) ?? before,
              now,
              fresh.exposure,
            ),
          });
        })
        // The server decides what a run uses either way; a check that failed only goes unsaid.
        .catch(() => undefined)
    );
  };
  const hearRef = useRef(hear);
  hearRef.current = hear;

  // A read of the pick from anywhere (a send, the window coming back into focus) is heard.
  useEffect(() => {
    if (!choosable || saved.data === undefined || save.isPending) return;
    void hearRef.current(saved.data);
  }, [choosable, saved.data, save.isPending]);

  return {
    defaultModel: botDefault?.model,
    /** The Bot's default whole, with its effort and connection: what the picker's Auto follows. */
    defaultPick: botDefault,
    /** What the picker shows. Undefined until both the catalogue and the pick have loaded. */
    value:
      choosable && saved.data === undefined
        ? undefined
        : shownPick(picked, catalogue, botDefault),
    saving: save.isPending,
    /**
     * The AI connection the next run would use, when it is connected but can't run now, and why
     * (the choice's `stopped`). Null when it can run, or from an OpenBot older than several.
     */
    stopped: saved.data?.stopped ?? null,
    /**
     * What the composer says about the pick: the chosen model doesn't work with this Bot yet, or
     * it stopped being offered.
     */
    notice:
      (!save.isPending && saved.data?.unverified && catalogue
        ? unverifiedModelNotice(
            saved.data.unverified.label,
            catalogue.models.find(
              (option) =>
                option.id === (botDefault?.model ?? catalogue.default),
            )?.label ??
              botDefault?.model ??
              catalogue.default,
          )
        : null) ??
      (withdrawn?.channelId === channelId ? withdrawn.notice : null),
    /*
     * Waits only for a pick still being saved: the run reads the saved pick, so it must be there.
     * Read the ref at submission time, including a choice made before React renders again.
     *
     * NOT FOR THE SERVER'S ANSWER. The server reads the pick when the run starts, so the message
     * goes at once on the pick this screen holds, and what the conversation runs on is asked again
     * beside it, which brings the picker in line and says a withdrawn pick in the composer. Every
     * send used to wait on that read first (and on reading the model list again after it), for an
     * answer that changes what the screen says, never what the run uses.
     */
    beforeSend: async () => {
      await pendingSave.current;
      if (!choosable) return;
      void queryClient
        .fetchQuery({
          ...conversationModelQueryOptions(channelId),
          staleTime: 0,
        })
        .then((now) => hear(now))
        // The server reads the pick when the run starts; a failed look here holds nothing back.
        .catch(() => undefined);
    },
    choose: (pick: ModelPick) => {
      const requested = requestFor(pick, catalogue, botDefault);
      // The person's own choice: whatever it turns into on the server is theirs, not withdrawn.
      known.current = { channelId, model: requested.model };
      setWithdrawn(null);
      const pending = save.mutateAsync(
        { channelId, pick: requested },
        {
          onError: (error) => {
            // The save failed, so what the server holds is not what was asked for: start again.
            known.current = null;
            toast.add({
              id: SAVE_FAILED_TOAST,
              title: error.message,
              // OpenBot holding off for now is news, not a failure (lib/load-failure.tsx).
              type: failureToastType(error),
            });
          },
        },
      );
      pendingSave.current = pending;
      // The mutation reports save errors through the toast above. A send waiting on the original
      // promise still rejects, so its composer keeps the draft instead of running the old model.
      void pending.then(
        () => {
          if (pendingSave.current === pending) pendingSave.current = null;
        },
        () => {
          if (pendingSave.current === pending) pendingSave.current = null;
        },
      );
    },
  };
}

const NOTHING_PICKED: ConversationModelInput = { model: null, effort: null };

/** Whether a pick says anything: both halves null is the default, which needs no saving. */
const says = (pick: ConversationModelInput) =>
  pick.model !== null || pick.effort !== null;

/**
 * The pick for a conversation that does not exist yet. Held until the first message creates the
 * conversation, which saves it before that message runs (`lib/channels/start.ts`): in the page, or,
 * for a box that keeps its unsent message, with that message (`kept`, `useDraftPicks`).
 */
export function useDraftModel(
  catalogue: ModelCatalogue | undefined,
  botModel?: AgentProfile["defaultModel"],
  kept?: KeptPick<ConversationModelInput>,
) {
  const botDefault = offeredBotDefault(botModel, catalogue);
  const inPage = useState<ConversationModelInput>();
  const [pick, setPicked] = kept ?? inPage;
  const picked = pick ?? NOTHING_PICKED;
  const value = shownPick(picked, catalogue, botDefault);
  const requested = value ? requestFor(value, catalogue, botDefault) : null;
  return {
    defaultModel: botDefault?.model,
    /** The Bot's default whole, with its effort and connection: what the picker's Auto follows. */
    defaultPick: botDefault,
    value,
    /** What to save with the new conversation: nothing, when both are the defaults. */
    requested: requested && says(requested) ? requested : null,
    /**
     * `requested` and what the picker shows for it, as the message is sent, from the list its picker
     * reads (`picker`). A pick kept from before a reload is there before that list is, and a message
     * sent in between must still run on it, so the list is waited for. When it can't be read, the
     * pick goes as it was made and the server decides. Null when there is nothing to save.
     */
    atSend: async (
      picker: PickerFor,
    ): Promise<{
      request: ConversationModelInput;
      shown?: ModelPick;
      catalogue?: ModelCatalogue;
    } | null> => {
      if (!says(picked)) return null;
      const list =
        catalogue ??
        (await queryClient
          .fetchQuery(modelCatalogueQueryOptions(picker))
          .catch(() => undefined));
      if (!list) return { request: picked };
      const own = offeredBotDefault(botModel, list);
      const shown = shownPick(picked, list, own);
      const request = shown && requestFor(shown, list, own);
      return request && says(request)
        ? { request, shown, catalogue: list }
        : null;
    },
    choose: (next: ModelPick) => {
      const request = requestFor(next, catalogue, botDefault);
      setPicked(says(request) ? request : undefined);
    },
  };
}

/**
 * Said when the Bot a message went to takes no model pick, so the pick was not saved. The person
 * picked before OpenBot picked the Bot, and a pick that silently does nothing is a surprise. Whatever
 * the reason (a Bot connected from outside OpenBot, or one set to hand work out), the person reads
 * the same thing: the Bot picks its own model.
 */
function sayModelNotUsed(bot: AgentProfile) {
  toast.add({
    id: "home-model-not-used",
    type: "info",
    title: `${bot.name} picks its own model, so it doesn't use the one you picked.`,
  });
}

/**
 * The pick for a first message whose Bot is not chosen yet: the default Bot takes it when the message is
 * sent, or the person names one with `@`. Home and a new conversation with nobody in To: both
 * offer it, and both save it the same way.
 *
 * It starts on the catalogue's default. `pickFor` is what `startPicked` (and a start with an `@`)
 * asks once the Bot is known: the pick to save with that Bot's conversation, before the first
 * message runs, and the line to say once it has started when that Bot takes no pick
 * (`takesNoModelChoice`). Nothing to save, and nothing to say, while the pick is the default: the
 * Bot's own default runs. Any other pick runs, whatever the Bot's default is, a Bot that hands work
 * out included (its own turn answers on the pick). A Bot that could not be read takes the pick, as
 * `useBotModelTaking` reads it.
 */
export function usePickedBotModel(
  catalogue: ModelCatalogue | undefined,
  roster: readonly AgentProfile[] | undefined,
  /**
   * The Bot the message already goes to, when the box knows it before sending: the Bot the box is
   * locked to (`/?bot=`), or one named with `@`. Undefined while OpenBot is still to pick.
   */
  addressed?: AgentProfile,
  /** Where the box keeps the pick with its unsent message (`useDraftPicks`). */
  kept?: KeptPick<ConversationModelInput>,
) {
  /*
   * THE ADDRESSED BOT'S OWN DEFAULT, BEFORE THE FIRST MESSAGE. With a Bot already in the box, the
   * picker shows that Bot's default, as ChatGPT starts a GPT's conversation on the GPT's recommended
   * model, because that is what the first message runs on. It used to show the catalogue's default
   * whatever Bot was in the box (Atai, 1.2.14: Sales Assistant set to GPT-6.2 Astra at High, the
   * box read GPT-6.2 Sol at Low), and a hand pick of the catalogue default was then saved as
   * "the default" and ran on the Bot's.
   */
  const draft = useDraftModel(catalogue, addressed?.defaultModel, kept);
  const pickFor = async (
    agentId: string,
  ): Promise<{ pick: ConversationModelInput | null; notUsed?: () => void }> => {
    // On the default (untouched, Auto, or picked by hand), the pick follows the Bot's own default.
    const sending = await draft.atSend({ botId: addressed?.id });
    if (!sending) return { pick: null };
    const bot =
      roster?.find((agent) => agent.id === agentId) ??
      (await queryClient
        .fetchQuery(agentQueryOptions(agentId))
        .catch(() => undefined));
    if (bot && (await takesNoModelChoice(queryClient, bot)))
      return { pick: null, notUsed: () => sayModelNotUsed(bot) };
    /*
     * THE PERSON'S PICK OVER THE BOT'S DEFAULT. What the picker showed is saved as it reads against
     * the Bot the message went to. Saved against the catalogue's default instead, a pick of the
     * default model at another effort was kept as "the default", and the Bot's own default replaced
     * it in that conversation, in the run and in the picker. Against the Bot's default, the default
     * model is named outright (`pinModel`), and nothing is saved only for the Bot's default itself.
     */
    if (!sending.shown) return { pick: sending.request };
    const request = requestFor(
      sending.shown,
      sending.catalogue,
      offeredBotDefault(bot?.defaultModel, sending.catalogue),
    );
    return { pick: says(request) ? request : null };
  };
  return { ...draft, pickFor };
}
