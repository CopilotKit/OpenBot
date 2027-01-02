import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef } from "react";
import { HandoffPanel } from "@/components/agents/handoff-panel";
import { BotApprovalRules } from "@/components/approvals/bot-rules";
import { allowedModelsSummary } from "@/components/bot-admin/allowed-models";
import { SkillsSections } from "@/components/bot-profile/access";
import { BotActivitySections } from "@/components/bot-profile/activity";
import {
  DefaultModelFields,
  useAllowedModels,
  useDefaultModelEditor,
} from "@/components/bot-profile/default-model";
import { REMOVE_KEY_SAID } from "@/components/bot-profile/key-page";
import { ConnectionSection } from "@/components/bot-profile/setup";
import { IdentityForm } from "@/components/bot-profile/setup-fields";
import { ReachingYou } from "@/components/delivery/reaching-you";
import {
  IconBell,
  IconBook,
  IconBrain,
  IconListCheck,
  IconPlug,
  IconShieldCheck,
  IconTrash,
} from "@/components/icons";
import { MemorySources } from "@/components/memory/sources";
import {
  OFFER_TITLE,
  offerFailure,
  offerSaid,
} from "@/components/notifications/notifications-offer-row";
import { useNotificationsOffer } from "@/components/notifications/use-notifications-offer";
import { Button } from "@/components/ui/button";
import { updateAgentMutationOptions } from "@/lib/agents/mutations";
import type { AgentProfile } from "@/lib/agents/queries";
import { canEditBot } from "@/lib/bot-admin/can-edit";
import { setBotNotifyMutationOptions } from "@/lib/bot-lifecycle/mutations";
import {
  type BotNotify,
  botLifecycleQueryOptions,
} from "@/lib/bot-lifecycle/queries";
import { failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";
import {
  AddFactPage,
  BotConversations,
  BotFacts,
  BotLibrary,
  ConversationSharing,
  GrantsPage,
  SharingChoices,
} from "./bot-page-lists";
import { BotPluginsSections } from "./bot-plugins";
import { SharingAccess } from "./bot-sharing-access";
import { BotUsageGroup, BotUsagePage } from "./bot-usage";
import { InstructionsFilePage } from "./instructions-files";
import { BOT_PAGE_TITLES, type BotPageScreen } from "./page-titles";
import {
  ButtonRow,
  InfoRow,
  LinkRow,
  type RowChoice,
  SelectRow,
  useFollow,
} from "./rows";
import {
  AgentUrlPage,
  AllowedModelsPage,
  DeleteBotPage,
  KeyPage,
  RemoveKeyPage,
  ResetBotPage,
} from "./setup-pages";

/*
 * THE PAGES OF BOT SETTINGS, opened in the side panel with Back, as the new design opens them
 * (`botPages`): each draws today's section of the Bot's page for that area, so there is one copy of
 * each area's reads, writes and rules, and adds the rows the design puts under it.
 */

// The titles are light, for the openers that load without the pages (open-bot-settings.tsx).
export { BOT_PAGE_TITLES, type BotPageScreen };

/**
 * The pages drawn here; Setup is drawn with the profile (bot-settings-panel.tsx), Explore Bots,
 * about every Bot rather than this one, in explore-bots.tsx, and Computer settings in
 * computer-settings.tsx.
 */
export type BotSectionScreen = Exclude<
  BotPageScreen,
  "setup" | "bots" | "computer"
>;

/** Today's levels, in the design's words for the page's choice (Notifications). */
const NOTIFY_CHOICES: readonly RowChoice<BotNotify>[] = [
  { value: "all", label: "Everything" },
  { value: "needs_input", label: "Only when it needs me" },
  { value: "none", label: "Nothing (badges only)" },
];

/**
 * One page of Bot settings for `bot`. `open` opens another page of the panel, as a row that leads to
 * one does (Approvals' Connector actions opens Plugins); `back` returns to the page before.
 */
export function BotSectionPage({
  bot,
  screen,
  open,
  back,
}: {
  bot: AgentProfile;
  screen: BotSectionScreen;
  open: (screen: BotPageScreen) => void;
  back: () => void;
}) {
  return (
    <div className="bot-settings" data-page={screen}>
      <PageContent back={back} bot={bot} open={open} screen={screen} />
    </div>
  );
}

function PageContent({
  bot,
  screen,
  open,
  back,
}: {
  bot: AgentProfile;
  screen: BotSectionScreen;
  open: (screen: BotPageScreen) => void;
  back: () => void;
}) {
  const follow = useFollow();
  switch (screen) {
    case "skills":
      return (
        <>
          <Section>
            <SkillsSections agent={bot} />
          </Section>
          <After>
            <LinkRow
              icon={IconBook}
              link={{ to: "/settings/skills" }}
              onFollow={follow}
              title="Manage my skills"
            />
          </After>
        </>
      );
    case "connectors":
      return (
        <>
          <Section>
            <BotPluginsSections agent={bot} />
          </Section>
          <After>
            <LinkRow
              icon={IconPlug}
              link={{ to: "/connections" }}
              onFollow={follow}
              title="All connectors"
            />
          </After>
        </>
      );
    case "memory":
      // The design's facts, Add fact and Every Bot; then where the Bot reads facts in from.
      return (
        <>
          <BotFacts bot={bot} open={open} />
          <After>
            <Section>
              <MemorySources agentId={bot.id} />
            </Section>
          </After>
        </>
      );
    case "fact":
      return <AddFactPage back={back} />;
    case "activity":
      // The Bot's conversations, as the design lists them; then its work, as today's page does.
      return (
        <>
          <BotConversations bot={bot} />
          <BotUsageGroup bot={bot} open={open} />
          <After>
            <Section>
              <BotActivitySections agentId={bot.id} />
            </Section>
          </After>
        </>
      );
    case "library":
      return <BotLibrary bot={bot} />;
    case "usage":
      return <BotUsagePage bot={bot} />;
    case "approvals":
      return (
        <>
          <Section>
            <BotApprovalRules agentId={bot.id} mayChangeBot={canEditBot(bot)} />
          </Section>
          <After>
            <LinkRow
              icon={IconShieldCheck}
              link={{ to: "/settings/approvals" }}
              onFollow={follow}
              sub="Every Bot"
              title="Approval mode"
            />
            <ButtonRow
              icon={IconPlug}
              onClick={() => open("connectors")}
              sub="Manage what this Bot can do."
              title="Connector actions"
            />
          </After>
        </>
      );
    case "sharing":
      // The design's three choices, which with People and teams and Copy link publish and unpublish
      // it; then what today's page has beyond them, each once and in the design's rows
      // (bot-sharing-access.tsx): whose accounts its apps use, Share conversations, Bot Admin's
      // Shared with and Check access, and its assignments. Never today's sections under them.
      return (
        <>
          <SharingChoices bot={bot} open={open} />
          <ConversationSharing bot={bot} />
          <SharingAccess bot={bot} />
        </>
      );
    case "grants":
      return <GrantsPage back={back} bot={bot} />;
    case "reach":
      return (
        <>
          <NotifyLevel bot={bot} />
          <p className="bot-settings-copy">Badges always show in OpenBot.</p>
          <BrowserNotificationsOffer />
          <After>
            <LinkRow
              icon={IconBell}
              link={{ to: "/settings/notifications" }}
              onFollow={follow}
              sub="Every Bot"
              title="Where updates go"
            />
          </After>
          <Section>
            <ReachingYou agentId={bot.id} />
          </Section>
        </>
      );
    case "identity":
      return (
        <Section>
          <IdentityForm agent={bot} />
        </Section>
      );
    case "model":
      return <DefaultModelPage back={back} bot={bot} open={open} />;
    case "agent":
      // The Agent URL and Key open their pages here, not today's screens at their addresses.
      return (
        <Section>
          <ConnectionSection
            agent={bot}
            open={{ agentUrl: () => open("agentUrl"), key: () => open("key") }}
          />
        </Section>
      );
    case "agentUrl":
      return <AgentUrlPage back={back} bot={bot} />;
    case "key":
      return (
        <KeyPage
          back={back}
          bot={bot}
          removeRow={
            <ButtonRow
              chevron={false}
              icon={IconTrash}
              onClick={() => open("removeKey")}
              sub={REMOVE_KEY_SAID}
              title="Remove key"
              tone="danger"
            />
          }
        />
      );
    case "removeKey":
      return <RemoveKeyPage back={back} bot={bot} done={() => open("agent")} />;
    case "handoffs":
      return (
        <Section>
          <HandoffPanel agentId={bot.id} titled={false} />
        </Section>
      );
    case "allowedModels":
      return <AllowedModelsPage back={back} bot={bot} />;
    case "reset":
      return <ResetBotPage back={back} bot={bot} />;
    case "delete":
      return <DeleteBotPage back={back} bot={bot} />;
    case "instructionsFile":
      return <InstructionsFilePage bot={bot} />;
  }
}

/** Today's section of the Bot's page, drawn in the panel's rows (bot-settings.css). */
function Section({ children }: { children: ReactNode }) {
  return <div className="bot-settings-section">{children}</div>;
}

/** The rows the design puts under a page, after a rule. */
function After({ children }: { children: ReactNode }) {
  return <div className="bot-settings-group">{children}</div>;
}

/** How much of this Bot's work reaches you: the same level the Bot's page sets. */
function NotifyLevel({ bot }: { bot: AgentProfile }) {
  const lifecycle = useQuery(botLifecycleQueryOptions(bot.id));
  const notify = useMutation(setBotNotifyMutationOptions(queryClient));
  const label = `Notifications from ${bot.name}`;
  return (
    <>
      <SelectRow
        choices={NOTIFY_CHOICES}
        disabled={!lifecycle.data || notify.isPending}
        label={label}
        onChange={(level) => {
          notify.reset();
          notify.mutate({ agentId: bot.id, notify: level });
        }}
        value={lifecycle.data?.notify ?? "all"}
      />
      {notify.error ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(notify.error)}
        </p>
      ) : null}
    </>
  );
}

/**
 * Browser notifications, until they are on: today's Bot page offers them beside its Notifications
 * level, and the design leaves the offer out, so it stays, drawn as the panel's row. Turn on is the
 * same one press as the offer in a conversation and Settings' switch (`useNotificationsOffer`), so a
 * yes anywhere takes it away here. On an iPhone or iPad, the sentence that says what to do first
 * instead of a button that can't work yet; nothing where they are on, blocked or can't show.
 */
function BrowserNotificationsOffer() {
  const { offer, turnOn, pending, error } = useNotificationsOffer();
  if (offer === null) return null;
  const failed = offerFailure(error);
  return (
    <div className="bot-settings-group" data-notifications-offer="">
      <InfoRow icon={IconBell} sub={offerSaid(offer)} title={OFFER_TITLE}>
        {offer === "button" ? (
          <Button
            className="bot-settings-act"
            disabled={pending}
            onClick={() => turnOn()}
            size="sm"
            variant="outline"
          >
            Turn on
          </Button>
        ) : null}
      </InfoRow>
      {failed ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(failed)}
        </p>
      ) : null}
    </div>
  );
}

/**
 * The Bot's default model, chosen in the page: OpenBot's default or a model of its own, with the
 * editor Setup's dialog uses. Saved, it returns to Setup.
 */
function DefaultModelPage({
  bot,
  back,
  open: openPage,
}: {
  bot: AgentProfile;
  back: () => void;
  open: (screen: BotPageScreen) => void;
}) {
  const update = useMutation(updateAgentMutationOptions(queryClient));
  // A refusal stays on the page with the server's words (`DefaultModelFields`); a save goes back.
  const editor = useDefaultModelEditor(bot, async (defaultModel) => {
    await update.mutateAsync({ agentId: bot.id, input: { defaultModel } });
    back();
  });
  const follow = useFollow();
  // The choice starts from what is saved, once the models are known.
  const started = useRef(false);
  const { catalogue, open } = editor;
  useEffect(() => {
    if (started.current || !catalogue) return;
    started.current = true;
    open();
  }, [catalogue, open]);
  if (!bot.canManage)
    return (
      <>
        <p className="bot-settings-copy">The owner chose {editor.summary}.</p>
        <AllowedModelsRow bot={bot} open={openPage} />
      </>
    );
  return (
    <>
      <p className="bot-settings-copy">
        New conversations use this model. Current conversations keep their own
        choice.
      </p>
      <div className="bot-settings-form">
        <DefaultModelFields editor={editor} saving={update.isPending} />
        <div>
          <Button
            disabled={!editor.changed || update.isPending}
            onClick={() => void editor.save()}
            size="sm"
          >
            Save
          </Button>
        </div>
      </div>
      {/* Under the list, as today's Setup puts it under Default model. */}
      <AllowedModelsRow bot={bot} open={openPage} />
      <After>
        <LinkRow
          icon={IconBrain}
          link={{ to: "/settings/providers" }}
          onFollow={follow}
          title="AI providers"
        />
      </After>
    </>
  );
}

/**
 * Allowed models, under the Default model page's list, for whoever may choose them today (Bot Admin
 * offered, and the Bot's owner, a Bot admin of it or an admin): the Bot's choice, opening its page.
 */
function AllowedModelsRow({
  bot,
  open,
}: {
  bot: AgentProfile;
  open: (screen: BotPageScreen) => void;
}) {
  const models = useAllowedModels(bot);
  if (!models) return null;
  return (
    <ButtonRow
      icon={IconListCheck}
      onClick={() => open("allowedModels")}
      sub={allowedModelsSummary(models)}
      title="Allowed models"
    />
  );
}
