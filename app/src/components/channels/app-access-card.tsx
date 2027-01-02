import type { ConnectPrompt } from "@openbot/shared/connect-prompt";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  AppAccessAction,
  appAccessSentence,
  namesAnAdmin,
  type OpenApps,
  useOpenApps,
  useOwnerless,
} from "@/components/plugins/app-access-action";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { agentQueryOptions } from "@/lib/agents/queries";
import { type AppAccess, botAppQueryOptions } from "@/lib/app-access/queries";
import { SHARED_BOT_APPS } from "@/lib/app-access/restriction";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { useDeclaredBotId } from "@/lib/copilot/active-bot";
import { type CardPlace, useCarryOn } from "@/lib/copilot/carry-on";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { type AdminName, withAdmins } from "@/lib/organizations/admin-names";
import { useOrganizationAdmins } from "@/lib/organizations/queries";
import { ConnectAppCard } from "./connect-app-card";

/**
 * A work app a Bot could not use, in front of the person, with the one thing that would let it.
 *
 * WHAT DRAWS ONE. Every way an app is out of reach for a call now reaches the transcript carrying
 * the same marker (`@openbot/shared/connect-prompt`): a person who has not connected, a Shared app
 * with no team account, an account the vendor has lost, and — with no call refused at all — the
 * `show_app_access` tool a Bot calls for an app it holds nothing for, switched off or not granted.
 * They used to end in three different places: a card with Connect, a sentence telling the person to
 * ask an administrator, and a sentence naming a settings page.
 *
 * LIVE, NEVER WHAT THE REFUSAL SAID. The marker names an app and a Bot; the state is asked of the
 * server for this person on that Bot when the card is drawn, and the shared app-access piece draws
 * that with the button that goes with it. A card scrolled back to an hour later says what is true
 * now — connected since, granted since, the request approved — and never offers a step that has
 * already been taken. Every write those buttons make refreshes the same key, so the card follows.
 *
 * THE ONE PLACE THE REFUSAL WINS. The call that finds an account gone at the vendor deletes its row,
 * so the live state normally says so itself. A refusal from before that, over a row that still
 * stands, reads `ready` live — and this card is drawn over exactly the call that failed. So a
 * `reconnect` or `shared` refusal over a live `ready` is drawn as the refusal says — unless the
 * account was connected after the refusal, which is the reconnection. Anything else live is newer
 * than the refusal and is drawn as it is.
 *
 * ACTIONS THE BOT WASN'T GIVEN. A Bot that holds an app but needs more of it than it was given (it
 * may read a calendar, and the task is to recolour an event) asks with a `tools` prompt naming the
 * actions and what they are for. The card reads the app for exactly those actions, so a Bot that
 * holds the app but not them reads as not given, and every button below gives, or asks for, exactly
 * those. The sentence says what the Bot can't do yet, in its own words, not the actions' names.
 *
 * AND THEN THE TASK CARRIES ON. Once the app is ready — connected in the other tab, switched on and
 * given by an admin — the card sends the conversation on by itself, or offers Continue where it was
 * not watching when that happened. `place` is where the card sits in its conversation, without
 * which (a card drawn outside one) it only says the app is ready. See `lib/copilot/carry-on.ts`.
 */
export function AppAccessCard({
  prompt,
  place,
  inline = false,
}: {
  prompt: ConnectPrompt;
  place?: CardPlace;
  /**
   * Drawn inside another card that already shows the app (a settings card that added it): only the
   * sentence and its button, with no border, logo or name of its own.
   */
  inline?: boolean;
}) {
  const declared = useDeclaredBotId();
  const agentId = prompt.agentId ?? declared;
  // A run nobody could answer carried on without the app: a notice, with no Bot to ask about.
  if (!agentId && prompt.carriedOn)
    return <CarriedOnNotice name={prompt.title} />;
  /*
   * A refusal from before refusals named their Bot, on a surface that declared none: there is no Bot
   * to ask about, so the card it was drawn as then is the card it is drawn as now.
   */
  if (!agentId) return <ConnectAppCard {...prompt} place={place} />;
  return (
    <LiveAppAccessCard
      agentId={agentId}
      inline={inline}
      place={place}
      prompt={prompt}
    />
  );
}

function LiveAppAccessCard({
  agentId,
  inline,
  place,
  prompt,
}: {
  agentId: string;
  inline: boolean;
  place: CardPlace | undefined;
  prompt: ConnectPrompt;
}) {
  // Only a `tools` prompt names actions; any other reason reads the app as a whole.
  const actions =
    prompt.reason === "tools" && prompt.actions?.length
      ? prompt.actions
      : undefined;
  const live = useQuery({
    ...botAppQueryOptions(agentId, prompt.serverId, actions),
    /*
     * Read again whenever this tab has the focus back. What changes the state usually happens in
     * another tab — a consent screen, an admin's page for the app — and the person returning here
     * is the moment the card should say what is true now.
     */
    refetchOnWindowFocus: true,
  });
  const access = live.data ? asRefused(live.data, prompt) : null;
  const name = access?.displayName ?? prompt.title;
  // Only asked for by "Let Research Bot use your Gmail?", the one sentence that names the Bot.
  // Named by the one rule: the coordinator's Bot is the checks across Bots in the new design.
  const listed = useListedBot();
  const read = useQuery(agentQueryOptions(agentId)).data;
  const bot = read ? listed.from(read.id, read.name) : undefined;
  const edition =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition ?? "team";
  // An admin is offered the step itself, so the sentence never tells them to ask one.
  const me = useQuery(currentUserQueryOptions());
  const admin = isOrganizationAdmin(me.data?.role);
  // Apps open: the Bot's owner gives it, and nobody is told to ask an admin for that.
  const knownOpen = useOpenApps(agentId);
  const open = knownOpen ?? null;
  // A Bot nobody owns: only an admin gives it apps. Its sentence waits until that is known.
  const knownOwnerless = useOwnerless(agentId);
  const ownerless = knownOwnerless ?? false;
  /*
   * Who a member is told to go to, read only where the sentence says only an admin can do it, and
   * only once it is known the person is not an admin themselves, whether apps are open, and whether
   * anybody owns the Bot.
   */
  const admins = useOrganizationAdmins(
    me.isSuccess &&
      knownOpen !== undefined &&
      knownOwnerless !== undefined &&
      access !== null &&
      namesAnAdmin(access, edition, admin, open, ownerless),
  );
  /*
   * A read that failed falls back to what this card was before it read anything, where that was a
   * card at all: a person's own missing connection still gets its Connect button. The other reasons
   * had only ever been a sentence, and the sentence is what is left.
   */
  const fallsBack =
    Boolean(live.error) && (prompt.reason ?? "connect") === "connect";
  // A refusal was blocked by definition; `show_app_access` says what it found.
  const blockedWhenAsked =
    prompt.reason !== "access" || prompt.blocked === true;
  const { carried, inHand, offer, sawBlocked } = useCarryOn({
    /*
     * The Connect card drawn instead carries on for this call; this one, never ready, must not wait.
     * Nor does a notice of a run that carried on without the app: that run is over, and nobody asked.
     */
    place: fallsBack || prompt.carriedOn ? undefined : place,
    ready: access ? access.state === "ready" : null,
    blockedWhenAsked,
    app: name,
  });
  /*
   * "IS READY NOW" ONLY FOR AN APP THAT WAS NOT. FOUND IN DOGFOODING: asked to connect a personal
   * mailbox beside a connected work one, a Bot showed Gmail's card, and because the card was the
   * latest thing in the conversation it read "Gmail is ready now", as if the job were done. Gmail had
   * been ready all along. A card whose app was ready when the Bot asked says what is true of it.
   */
  const becameReady = blockedWhenAsked || sawBlocked;
  /*
   * A RUN NOBODY COULD ANSWER CARRIED ON WITHOUT THE APP (`ConnectPrompt.carriedOn`). FOUND ON A
   * WALK-AWAY TASK (candidate 4, HX-06): a Reconnect card was put up with nobody there, and the task
   * then read Needs you. Claude Code's unattended runs ask nobody: the call is refused, Claude is told
   * nobody can approve it, the run carries on, and a server that needs signing in is said in a notice
   * (code.claude.com/docs/en/headless, /mcp). So this is OpenBot's notice, drawn as the run guard's:
   * what happened, and from the live state what would let the next run use the app, with its button.
   * Nothing here waits, and nothing carries the conversation on.
   */
  if (prompt.carriedOn)
    return (
      <CarriedOnNotice
        action={
          access && access.state !== "ready" && !access.cannotConnect ? (
            <AppAccessAction
              access={access}
              actions={actions}
              agentId={agentId}
            />
          ) : null
        }
        bot={bot}
        logo={access?.logo}
        name={name}
        serverId={prompt.serverId}
        state={access?.state}
        what={
          access && access.state !== "ready"
            ? refusedSentence(
                access,
                prompt,
                bot,
                edition,
                admin,
                admins,
                open,
                ownerless,
              )
            : access
              ? `${name} is ready now.`
              : null
        }
      />
    );
  if (fallsBack) return <ConnectAppCard {...prompt} place={place} />;
  /*
   * Nothing while the read is open — no placeholder, per the data-access rule — and a sentence of
   * the card's own if it failed. NOT the refusal's message: that was written for the model ("do not
   * browse to its website"), and reads as an instruction to the wrong reader. Otherwise the state,
   * which is the server's.
   */
  const sentence =
    live.isPending || knownOwnerless === undefined ? null : access ? (
      <p className="text-muted-foreground text-sm">
        {access.state !== "ready"
          ? refusedSentence(
              access,
              prompt,
              bot,
              edition,
              admin,
              admins,
              open,
              ownerless,
            )
          : becameReady && (carried || inHand || offer)
            ? `${name} is ready now.`
            : prompt.reason !== "access"
              ? `${name} is ready now. Ask again and the Bot can use it.`
              : refusedSentence(
                  access,
                  prompt,
                  bot,
                  edition,
                  admin,
                  admins,
                  open,
                  ownerless,
                )}
      </p>
    ) : (
      <p className="text-muted-foreground text-sm" role="alert">
        {name}'s status couldn't be loaded. Try again in a moment.
      </p>
    );
  const action =
    access && access.state !== "ready" ? (
      access.cannotConnect ? null : (
        <AppAccessAction access={access} actions={actions} agentId={agentId} />
      )
    ) : offer ? (
      <Button onClick={offer} size="sm">
        Continue
      </Button>
    ) : null;
  if (inline) {
    return (
      <div
        className="flex w-full flex-col gap-3"
        data-app-access={prompt.serverId}
        data-inline-card=""
        data-state={access?.state}
      >
        {sentence}
        {action ? <div className="flex justify-end">{action}</div> : null}
      </div>
    );
  }

  return (
    <Item
      className="my-2 max-w-2xl gap-x-3 gap-y-2.5 rounded-xl border-t-border-lit bg-card px-3 py-2.5"
      data-app-access={prompt.serverId}
      data-state={access?.state}
      size="sm"
      variant="outline"
    >
      <ItemMedia className="self-start" variant="icon">
        <PluginLogo appId={prompt.serverId} logo={access?.logo} name={name} />
      </ItemMedia>
      <ItemContent className="basis-44">
        <ItemTitle>{name}</ItemTitle>
        {sentence}
      </ItemContent>
      {action ? (
        // The open note takes its own row and aligns with the text after the mark and gap.
        <ItemActions className="ml-auto min-w-0 max-w-full flex-wrap justify-end has-data-[slot=request-note]:basis-full">
          {action}
        </ItemActions>
      ) : null}
    </Item>
  );
}

/**
 * OpenBot's notice that a run nobody could answer carried on without an app: one outlined row as the
 * run guard's note is drawn, the app's logo in the media tile, what happened, what would let the next
 * run use the app, and that step's button. `role="note"`: it asks nothing and nothing waits on it.
 */
function CarriedOnNotice({
  name,
  bot,
  logo,
  serverId,
  state,
  what,
  action,
}: {
  name: string;
  bot?: string | undefined;
  logo?: AppAccess["logo"] | undefined;
  serverId?: string;
  state?: AppAccess["state"] | undefined;
  what?: string | null;
  action?: ReactNode;
}) {
  return (
    <Item
      aria-label={`${name} notice`}
      className="my-2 w-full max-w-2xl bg-card"
      data-app-access={serverId}
      data-carried-on=""
      data-state={state}
      role="note"
      size="sm"
      variant="outline"
    >
      <ItemMedia variant="icon">
        <PluginLogo appId={serverId} logo={logo} name={name} />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="text-sm">
          {`${bot ?? "Your Bot"} carried on without ${name}.`}
        </ItemTitle>
        {what ? (
          <ItemDescription className="line-clamp-none text-sm">
            {what}
          </ItemDescription>
        ) : null}
      </ItemContent>
      {action ? <ItemActions className="ml-auto">{action}</ItemActions> : null}
    </Item>
  );
}

/**
 * The live state, or the refusal's where only the refusal can know: an account the vendor lost,
 * which the server still reads as `ready`. See the card's own comment.
 *
 * A lost team account is drawn as not connected with NO request to file — the server would answer
 * any request 409, since as far as it knows the account is fine — so the sentence says whose move it
 * is and the button is left out rather than offered and refused.
 *
 * A lost account on somebody else's Team Bot keeps the live `accountHolder`. Where that is the
 * owner's account, the override reads as the owner's reconnection — the sentence says only the owner
 * can, and `AppAccessAction` offers nothing — because a Reconnect pressed here would connect this
 * person's own account, which the Bot does not run on.
 */
function asRefused(live: AppAccess, prompt: ConnectPrompt): AppAccess {
  if (live.state !== "ready") return live;
  /*
   * Connected again since the refusal: that is the reconnection, and the live `ready` is true.
   * Compared as instants rather than as strings, because the two come from different clocks'
   * formatters and only the instant is the same.
   */
  if (
    prompt.at &&
    live.connectedAt &&
    Date.parse(live.connectedAt) > Date.parse(prompt.at)
  )
    return live;
  if (prompt.reason === "reconnect") return { ...live, state: "reconnect" };
  if (prompt.reason === "shared")
    return {
      ...live,
      state: "shared_not_connected",
      requestKind: null,
      request: null,
    };
  return live;
}

/** As the shared sentence, except a lost team account, which needs reconnecting rather than connecting. */
function refusedSentence(
  access: AppAccess,
  prompt: ConnectPrompt,
  bot: string | undefined,
  edition: "team" | "personal",
  admin: boolean,
  admins: readonly AdminName[],
  open: OpenApps,
  ownerless: boolean,
): string {
  /*
   * Actions the Bot wasn't given, of an app it holds: what it can't do yet, and for a person who
   * can't give them, who can. An admin, the Bot's owner where the app is theirs to give, and the one
   * person of a personal OpenBot have the button beside this, so they are never told to ask. With
   * apps open, an app open to Bot owners is its owner's to give, so nobody else is sent to an admin.
   * A Bot nobody owns has no owner to give it, so a member is sent to an admin, by name.
   */
  if (
    prompt.reason === "tools" &&
    (access.state === "not_granted" || access.state === "owner_grantable")
  ) {
    // The server's reason, where it gives one, decides who is named (`restrictedBy`).
    if (
      access.restrictedBy !== undefined &&
      access.state === "not_granted" &&
      edition === "team" &&
      !admin
    )
      return toolsSentence(
        access.displayName,
        prompt.need,
        bot,
        access.restrictedBy === null,
        admins,
        access.restrictedBy === "bot_not_yours",
        access.request !== null,
        access.restrictedBy === "bot_ownerless",
      );
    const ownersGive =
      open !== null &&
      edition === "team" &&
      access.ownerGrants === "any" &&
      !ownerless;
    const gives =
      access.state === "owner_grantable" ||
      admin ||
      edition === "personal" ||
      (ownersGive && open.owner);
    return toolsSentence(
      access.displayName,
      prompt.need,
      bot,
      gives,
      admins,
      ownersGive,
      access.request !== null,
    );
  }
  if (
    access.state === "shared_not_connected" &&
    prompt.reason === "shared" &&
    !access.requestKind
  )
    return admin
      ? `Your organization's ${access.displayName} account needs reconnecting.`
      : withAdmins(
          `Your organization's ${access.displayName} account needs reconnecting. Only an admin can reconnect it.`,
          admins,
        );
  return appAccessSentence(
    access,
    bot,
    edition,
    admin,
    admins,
    open,
    ownerless,
  );
}

/**
 * "Calendar Bot can't change an event's colour yet.", from the Bot's own few words for what the
 * actions do. Without them, the app is named instead. A person who can't give the actions is told
 * who can: the Bot's owner or an admin where apps are open and the app is open to owners
 * (`ownersGive`), with Request access beside it to ask, else an admin, by name where the admins are
 * known.
 */
function toolsSentence(
  app: string,
  need: string | undefined,
  bot: string | undefined,
  gives: boolean,
  admins: readonly AdminName[],
  ownersGive = false,
  requested = false,
  /** A Bot nobody owns: said as a shared Bot is everywhere (`SHARED_BOT_APPS`). */
  shared = false,
): string {
  const who = bot ?? "This Bot";
  const doing = plainNeed(need);
  const first = doing
    ? `${who} can't ${doing} yet.`
    : `${who} needs more of ${app} for this.`;
  if (gives) return first;
  if (shared) return `${first} ${withAdmins(SHARED_BOT_APPS, admins)}`;
  if (ownersGive)
    return `${first} Only its owner or an admin can give it that.${requested ? "" : " Request access to ask for it."}`;
  return withAdmins(`${first} Only an admin can give it that.`, admins);
}

/**
 * The need as the middle of a sentence: trimmed, with no leading "to" and no closing stop, and a
 * capital dropped unless it starts an acronym ("Change an event" reads "change an event", "PDF"
 * stays). Empty when nothing is left.
 */
function plainNeed(need: string | undefined): string {
  const words = (need ?? "")
    .trim()
    .replace(/^to\s+/i, "")
    .replace(/[\s.!;:,]+$/, "")
    .trim();
  return /^[A-Z][^A-Z]/.test(words)
    ? words.charAt(0).toLowerCase() + words.slice(1)
    : words;
}
