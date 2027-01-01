import type { Message } from "@ag-ui/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import { useDraftSkipApprovals } from "@/components/approvals/skip-approvals";
import { openBotPage } from "@/components/bot-settings/bot-settings-panel";
import {
  type ComposerDraft,
  toAgentOptions,
} from "@/components/channels/composer";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import { forgetSavedDraft } from "@/components/channels/composer/saved-draft";
import { useDraftPicks } from "@/components/channels/composer/use-draft-picks";
import { ConversationView } from "@/components/channels/conversation-view";
import { seedMessage } from "@/components/channels/transcript-messages";
import { ComputerPanelButton } from "@/components/computer/redesign-computer";
import { IconArrowLeft, IconArrowRight } from "@/components/icons";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { HomeRecipient } from "@/components/main-chat/home-recipient";
import { SubthreadFirstView } from "@/components/main-chat/subthread-first-view";
import { BACK_TYPE, HEADING_TYPE } from "@/components/main-chat/type";
import { useBotsInOwnOrder } from "@/components/main-chat/use-home-main-chat";
import { useMainChatSend } from "@/components/main-chat/use-main-chat-send";
import { keepHomeList } from "@/components/redesign-shell/shell-state";
import { useSidePanelIfAny } from "@/components/redesign-shell/side-panel/side-panel";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  takesNoModelChoice,
  useBotTakesModelChoice,
} from "@/lib/bot-agents/queries";
import {
  deploymentCapabilitiesQueryOptions,
  redesignQueryOptions,
  useAttachmentLimits,
  useMainChats,
  useNoBotComputers,
} from "@/lib/deployment/queries";
import { mentionLabel, messagePrompt } from "@/lib/channels/message-box-words";
import { finishAttributes } from "@/lib/finish";
import { type Failure, failureOf, failureSaid } from "@/lib/load-failure";
import { openMainChatNow, useOpenMainChat } from "@/lib/main-chat/mutations";
import { sendNewSubthread } from "@/lib/main-chat/new-subthread";
import { sendScope } from "@/lib/main-chat/send-scope";
import { useDraftModel, usePickerCatalogue } from "@/lib/models/run-model";
import { newId } from "@/lib/new-id";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import { useSkillCommands } from "@/lib/plugins/skill-commands";
import { searchTextEntry } from "@/lib/search-text";

/**
 * Where a new subthread's unsent words are kept: one draft, whichever Bot it is for, so choosing
 * another Bot in the box keeps the words, as Home's pill does.
 */
const DRAFT_KEY = "new-subthread";

/** Said when the Bot a draft names is not one of the person's. */
const NOT_YOURS = "This Bot isn't available to you.";

export const Route = createFileRoute("/_authed/_app/new-subthread")({
  staticData: { arrival: "conversation" },
  // The Bot the draft is for, read as text whatever the router parsed it into (`searchText`).
  validateSearch: (search: Record<string, unknown>): { agent?: string } => ({
    ...searchTextEntry("agent", search.agent),
  }),
  component: NewSubthread,
});

/**
 * A NEW SUBTHREAD, A DRAFT UNTIL ITS FIRST SEND. New Subthread opens this and makes nothing
 * (`useStartSubthread`): the design's "A draft here belongs to the person. Only an explicit send
 * starts work", and its contract, "Escape an untouched draft without adding an empty row". Claude
 * and ChatGPT do the same with a new chat, which exists once its first message is sent. So leaving it
 * untouched leaves nothing in any list; OpenBot Mobile's blank subthread (mobile/app/new-subthread.tsx)
 * is the same.
 *
 * - Headed Back to {Bot}, then New Subthread, as a subthread is.
 * - Its first view is the design's: the Bot, its starter, Use a skill and Explore Bots
 *   (`SubthreadFirstView`).
 * - The box has the Bot (another can be chosen, as on Home), the model and approvals. Send makes the
 *   subthread (`sendNewSubthread`), then the subthread opens in the draft's place and its screen
 *   sends the message as its first, with every tool this browser offers a Bot. A Bot tagged with `@`
 *   starts it with them too, as a tag in the main chat does.
 *
 * Where OpenBot keeps no main chats there are no subthreads: the address opens New chat.
 */
function NewSubthread() {
  const { agent } = Route.useSearch();
  const navigate = Route.useNavigate();
  const queryClient = useQueryClient();
  const mainChats = useMainChats();
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const redesign = useQuery(redesignQueryOptions());
  const roster = useQuery(agentListQueryOptions());
  const bots = useBotsInOwnOrder(roster.data);
  const bot = roster.data?.find((one) => one.id === agent);
  const panel = useSidePanelIfAny();
  const noComputers = useNoBotComputers() === true;
  const openMain = useOpenMainChat();
  const sendTagged = useMainChatSend();
  const kept = useDraftPicks(DRAFT_KEY);
  const skipApprovals = useDraftSkipApprovals(
    bot ? [bot.id] : [],
    kept("skipApprovals"),
  );
  const takesModel = useBotTakesModelChoice(bot);
  const models = usePickerCatalogue({ botId: bot?.id }, takesModel);
  const draftModel = useDraftModel(
    takesModel ? models.data : undefined,
    bot?.defaultModel,
    kept("chosenBotModel"),
  );
  const skillCommands = useSkillCommands(bot?.id ?? "");
  const attachmentLimits = useAttachmentLimits();
  const [sent, setSent] = useState<Message | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  /*
   * Made once for this draft and kept until its subthread is made: a try again after a dropped answer
   * finds the subthread the first try made, and is the same message, never a second of either.
   */
  const startKey = useRef(newId());
  const messageId = useRef(newId());

  // Both answers first: main chats read as off while either is on its way, as on a fresh load here.
  const known =
    (capabilities.data !== undefined || capabilities.isError) &&
    (redesign.data !== undefined || redesign.isError);
  if (known && !mainChats)
    return (
      <Navigate replace search={agent ? { agent } : {}} to="/channel/new" />
    );
  if (!mainChats || (roster.data === undefined && !roster.isError)) return null;

  const submit = async (draft: ComposerDraft) => {
    if (!bot || (!draft.text.trim() && draft.attachments.length === 0)) return;
    // Bots can't run until a card is added: the dialog says why, and the words stay in the box.
    if (stopIfNeedsCard()) throw new Error("A card is needed first.");
    setError(null);
    setSent(seedMessage(draft.text, messageId.current));
    try {
      const model = await draftModel.atSend({ botId: bot.id });
      const pick =
        model && !(await takesNoModelChoice(queryClient, bot))
          ? model.request
          : null;
      const tags = sendScope(
        { kind: "main", lead: bot.id },
        draft.agentIds ?? [],
      );
      if (tags) {
        /*
         * Bots tagged with `@`: the subthread is started with them, and opens as theirs too. On purpose
         * here, where the person asked for a new subthread; a tag in the main chat itself is a hand-off
         * to its Bot instead (lib/main-chat/send-scope.ts).
         */
        const { channel: main } = await openMainChatNow(queryClient, bot.id);
        await sendTagged({
          scope: { action: "new-subthread", botIds: tags.botIds },
          conversationId: main.id,
          members: main.agentIds,
          text: draft.text,
        });
      } else {
        const subthread = await sendNewSubthread(queryClient, {
          botId: bot.id,
          text: draft.text,
          startKey: startKey.current,
          attachments: draft.attachments,
          pick,
          skipApprovals: skipApprovals.choice,
        });
        // In the draft's place, as ChatGPT's new chat becomes the chat: Back goes where it came from.
        // Started from Home's list, it stays there (`keepHomeList`).
        await navigate({
          to: "/channel/$channelId",
          params: { channelId: subthread.id },
          replace: true,
          state: keepHomeList,
        });
      }
      forgetSavedDraft(DRAFT_KEY);
    } catch (caught) {
      setSent(null);
      setError(failureOf(caught, "Couldn't start the subthread. Try again."));
      throw caught;
    }
  };

  const finish = bot
    ? finishAttributes(bot.avatarSeed, bot.finish)["data-finish"]
    : undefined;
  const greeted = bot
    ? {
        id: bot.id,
        name: bot.name,
        avatarSeed: bot.avatarSeed,
        finish: bot.finish ?? null,
        roleDescription: bot.roleDescription,
      }
    : undefined;
  const openPage = (screen: "skills" | "bots") => {
    if (panel && bot)
      openBotPage(panel, { botId: bot.id, chatId: null }, screen);
    else void navigate({ to: "/bots" });
  };

  return (
    <div className="flex h-full flex-col">
      <div
        className="@container/conversation-header sticky top-0 flex min-h-12 flex-row items-center gap-2 px-3 py-2 md:min-h-14 md:px-5"
        data-slot="conversation-header"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <SidebarToggle />
          <div
            className="flex min-w-0 flex-1 items-center gap-[5px]"
            data-slot="main-chat-heading"
          >
            {bot ? (
              <>
                <button
                  aria-label={`Back to ${bot.name}`}
                  className={`inline-flex h-8 min-w-8 max-w-[38%] flex-[0_1_auto] items-center gap-1.5 rounded-md ps-1.5 pe-2 text-foreground hover:bg-muted @max-[735px]/conversation-header:gap-0 phone:min-h-11 phone:min-w-11 phone:justify-center phone:gap-0 phone:p-0 ${BACK_TYPE}`}
                  // A phone's swipe in from the left edge goes where this goes (lib/phone/edge-back.ts).
                  data-phone-back=""
                  disabled={openMain.pending}
                  onClick={() => void openMain.open(bot.id)}
                  title={`Back to ${bot.name}`}
                  type="button"
                >
                  <IconArrowLeft
                    aria-hidden
                    className="hidden size-4 text-muted-foreground @max-[735px]/conversation-header:block phone:block phone:size-5"
                  />
                  <span className="inline-flex shrink-0 @max-[735px]/conversation-header:hidden phone:hidden">
                    <BotOrb
                      finish={bot.finish ?? null}
                      name={bot.name}
                      seed={bot.avatarSeed}
                      size={18}
                    />
                  </span>
                  <span className="min-w-0 truncate phone:hidden">
                    <bdi>{bot.name}</bdi>
                  </span>
                </button>
                <span aria-hidden className="inline-flex shrink-0 phone:hidden">
                  <IconArrowRight className="size-3.5 text-soft" />
                </span>
              </>
            ) : null}
            <h1
              className={`ms-[2px] min-w-0 truncate focus:outline-none ${HEADING_TYPE}`}
              data-slot="subthread-heading"
              id="pageHeading"
              tabIndex={-1}
            >
              New Subthread
            </h1>
          </div>
        </div>
        {/*
         * The head's Computer, as a subthread's head has it: the Bot's computer is there before the
         * first send. Call and Files and links need the subthread, which the first send makes.
         */}
        {bot && panel && !noComputers ? (
          <div className="conversation-head-tools flex shrink-0 flex-row items-center gap-1.5">
            <ComputerPanelButton botId={bot.id} name={bot.name} />
          </div>
        ) : null}
      </div>
      <ConversationView
        // Another Bot tagged with `@` starts the subthread with them too.
        agents={toAgentOptions(
          roster.data?.filter((one) => one.id !== bot?.id),
        )}
        attachmentLimits={attachmentLimits}
        autoFocus
        busy={sent !== null}
        commands={skillCommands}
        disabled={!bot}
        draftKey={DRAFT_KEY}
        {...(finish ? { finish } : {})}
        {...(greeted && !sent
          ? {
              firstView: (
                <SubthreadFirstView
                  bot={greeted}
                  onExplore={() => openPage("bots")}
                  onSkills={() => openPage("skills")}
                  onStart={(text) =>
                    void submit({
                      text,
                      commandIds: [],
                      attachments: [],
                      agentId: bot?.id ?? null,
                      isEmpty: false,
                    }).catch(() => undefined)
                  }
                />
              ),
            }
          : {})}
        holdsFilesUntilSent
        // The box as a subthread's is in the new design: Message {Bot}…, and @ is Mention a Bot.
        mention={mentionLabel("other")}
        {...(bot ? { composerPrompt: messagePrompt(bot.name) } : {})}
        messages={sent ? [sent] : []}
        modelPicker={
          bot ? (
            <>
              <HomeRecipient
                bots={bots}
                current={bot}
                disabled={sent !== null}
                inConversation
                onChoose={(botId) =>
                  void navigate({
                    replace: true,
                    search: { agent: botId },
                    state: keepHomeList,
                  })
                }
              />
              <ModelPicker
                catalogue={takesModel ? models.data : undefined}
                defaultModel={draftModel.defaultModel}
                defaultPick={draftModel.defaultPick}
                onChange={draftModel.choose}
                value={draftModel.value}
              />
              {skipApprovals.picker}
            </>
          ) : undefined
        }
        notice={
          error || (roster.isSuccess && !bot) ? (
            <p className="px-3.5 pb-2 text-destructive text-sm" role="alert">
              {error ? failureSaid(error) : NOT_YOURS}
            </p>
          ) : null
        }
        onSubmit={submit}
        pending={sent !== null}
        severalAgents
      />
    </div>
  );
}
