import { appName } from "@openbot/shared/app-name";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useState } from "react";
import { ConnectorsPageLink } from "@/components/connections/connectors-page-link";
import {
  IconApps,
  IconBox,
  IconChevronRight,
  IconPlug,
  IconPlus,
} from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import {
  AppAccessAction,
  appAccessSentence,
  namesAnAdmin,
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
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import type { AgentProfile } from "@/lib/agents/queries";
import {
  giveBotAppMutationOptions,
  takeBackBotAppMutationOptions,
} from "@/lib/app-access/mutations";
import {
  type AppAccess,
  botAppsQueryOptions,
  type GiveableApp,
  giveableAppsQueryOptions,
} from "@/lib/app-access/queries";
import { SHARED_BOT_APPS } from "@/lib/app-access/restriction";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import {
  deploymentCapabilitiesQueryOptions,
  useRedesign,
} from "@/lib/deployment/queries";
import { failureSaid, isHeld, loadFailure } from "@/lib/load-failure";
import { useManagePaths } from "@/lib/manage-paths";
import { withAdmins } from "@/lib/organizations/admin-names";
import { useOrganizationAdmins } from "@/lib/organizations/queries";
import { setPluginGrantMutationOptions } from "@/lib/plugins/mutations";
import {
  agentPluginsQueryOptions,
  type GrantedPlugins,
} from "@/lib/plugins/queries";
import { toolName } from "@/lib/plugins/tool-words";
import { readSettled } from "@/lib/settled-read";
import { type Skill, skillListQueryOptions } from "@/lib/skills/queries";
import { NotReadYet } from "@/lib/value-unknown";
import { queryClient } from "@/query-client";

/**
 * An app's name for a connector key, by the one naming rule (`@openbot/shared/app-name`).
 *
 * ONLY FOR A CONNECTOR THE APP-ACCESS READ DID NOT NAME. Every app that read names is drawn by its
 * own display name. This used to put the key in words itself, so the Proactivity tab, which reads
 * only the grants, said "Composio Gmail" and "Openbot Settings" (end-to-end test of Proactivity 2).
 */
function connectorName(key: string): string {
  return appName(key);
}

/**
 * Connector key → the labels of the tools this Bot holds on it.
 *
 * Named as the app's own page lists them (`toolName`), each as a command: "Create goal", where
 * Activity says what was done, "Created a goal". A list that said some of each read as a list of
 * two kinds of thing.
 *
 * Vendors prefix every tool with their own name — "Notion create pages" — which next to a row
 * already titled Notion reads as a stutter. Stripped only as a leading word, and re-cased, so
 * "Notion search" becomes "Search" while "Search notion pages" is left alone.
 */
function connectorTools(plugins: GrantedPlugins): Map<string, string[]> {
  const connectors = new Map<string, string[]>();
  for (const tool of plugins.tools) {
    const key = tool.ref.split("/")[0] ?? tool.ref;
    let label = toolName(key, tool.ref.slice(key.length + 1) || tool.ref);
    const prefix = `${key.toLowerCase()} `;
    if (label.toLowerCase().startsWith(prefix)) {
      const rest = label.slice(prefix.length);
      label = rest ? rest[0]?.toUpperCase() + rest.slice(1) : label;
    }
    connectors.set(key, [...(connectors.get(key) ?? []), label]);
  }
  return connectors;
}

/** How many apps this Bot holds tools on. For the summary on the Bot's page. */
export function connectorCount(plugins: GrantedPlugins): number {
  return connectorTools(plugins).size;
}

/**
 * The apps this Bot holds tools on, by name, for a summary that names them ("Gmail, Notion"). Each by
 * the name the app-access read gives it where that read is at hand (`named`), as the Bot's Apps page
 * draws it, and otherwise by the one naming rule.
 */
export function connectorNames(
  plugins: GrantedPlugins,
  named?: readonly Pick<AppAccess, "key" | "displayName">[],
): string[] {
  const names = new Map(named?.map((app) => [app.key, app.displayName]));
  return [
    ...new Set(
      [...connectorTools(plugins).keys()].map(
        (key) => names.get(key) ?? connectorName(key),
      ),
    ),
  ];
}

/**
 * A Bot's Apps page: your own apps it may use, one switch each, and every app it holds. Which other
 * Bots it may hand work to is on its Setup page (`components/bot-profile/setup.tsx`).
 */
export function AppsSections({ agent }: { agent: AgentProfile }) {
  /*
   * Every Bot has every connected app in the personal edition, so there is no switch per app here.
   * Nothing until the edition is known, so the personal edition never draws Your connectors for a moment.
   */
  const yourApps = useYourConnectorSwitches(agent) === true;
  return (
    <>
      {yourApps ? <YourApps agent={agent} /> : null}
      <Granted agentId={agent.id} kind="apps" mine={agent.mine} />
    </>
  );
}

/** A Bot's Skills page: your own skills on it, one switch each, and every skill it holds. */
export function SkillsSections({ agent }: { agent: AgentProfile }) {
  return (
    <>
      {agent.mine ? <YourSkills agentId={agent.id} /> : null}
      <Granted agentId={agent.id} kind="skills" mine={agent.mine} />
    </>
  );
}

/**
 * Your own apps, one switch each: the ones you connected that an admin lets owners give, and any you
 * already gave this Bot. Only on your own Bot, for the reason the server gives — see
 * the server.
 *
 * WHAT A SWITCH GIVES is what an admin's one press gives: the app's read-only actions. Every call
 * runs on the asking person's own account, even after the Bot is published to the team, so the
 * description says "your" only about the person reading it.
 *
 * AN APP AN ADMIN GAVE THIS BOT is drawn switched on and locked. Taking it away is the admin's, and
 * the server would refuse it.
 */
const CONNECTORS_UNREAD =
  "Couldn't load your connectors. Try again in a moment.";
const SKILLS_UNREAD = "Couldn't load your skills. Try again in a moment.";

function YourApps({ agent }: { agent: AgentProfile }) {
  const giveable = useQuery(giveableAppsQueryOptions());
  const held = useQuery(botAppsQueryOptions(agent.id));
  // What it holds, read by the section below too: while OpenBot holds off, that section says so once.
  const whole = useQuery(agentPluginsQueryOptions(agent.id));
  // The last switch the server refused, said once for the section. Each switch writes on its own.
  const [error, setError] = useState<Error | null>(null);
  if (giveable.isPending || held.isPending)
    return (
      <PageSection title="Your connectors">
        {giveable.isPending ? (
          <NotReadYet
            className="mt-4"
            loading="Loading your connectors"
            read={giveable}
            rows={2}
            said={CONNECTORS_UNREAD}
          />
        ) : (
          <NotReadYet
            className="mt-4"
            loading="Loading your connectors"
            read={held}
            rows={2}
            said={CONNECTORS_UNREAD}
          />
        )}
      </PageSection>
    );
  if (
    isHeld([giveable.error, held.error]) &&
    whole.data === undefined &&
    isHeld(whole.error)
  )
    return null;
  const rows = yourConnectorRows(giveable.data ?? [], held.data ?? []);
  return (
    <PageSection
      description={`Choose which of your connectors ${agent.name} can use. It always uses the account of whoever is asking.`}
      title="Your connectors"
    >
      {error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}
      {/* Without what it holds, every switch would be drawn off: said as a failure instead. */}
      {giveable.error || held.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure([giveable.error, held.error], CONNECTORS_UNREAD)}
        </p>
      ) : rows.length === 0 ? (
        <PageEmpty
          action={
            <Button
              render={(props) => <Link {...props} to="/connections" />}
              size="sm"
              variant="outline"
            >
              <IconPlug />
              Open Connectors
            </Button>
          }
          icon={IconApps}
          title="No connectors to give yet"
        >
          Connect an account to let your Bots use the service.
        </PageEmpty>
      ) : (
        <PageRows>
          {rows.map((app, index) => {
            const { granted, locked } = app;
            const yours = yoursSaid(app);
            return (
              <Fragment key={app.key}>
                {index > 0 ? <Separator /> : null}
                <Item data-app={app.key} size="sm">
                  <ItemMedia variant="icon">
                    <PluginLogo
                      appId={app.key}
                      logo={app.logo}
                      name={app.displayName}
                    />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{app.displayName}</ItemTitle>
                    <ItemDescription>
                      {locked
                        ? "An admin gave it to this Bot."
                        : granted
                          ? `${agent.name} can use ${yours}.`
                          : `${agent.name} can't use ${yours}.`}
                    </ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <BotAppSwitch
                      agentId={agent.id}
                      app={app.key}
                      granted={granted}
                      label={`Let ${agent.name} use ${app.displayName}`}
                      locked={locked}
                      onPress={() => setError(null)}
                      onRefused={setError}
                    />
                  </ItemActions>
                </Item>
              </Fragment>
            );
          })}
        </PageRows>
      )}
    </PageSection>
  );
}

/** One of your connectors on your own Bot, as its switch draws it. */
export type YourConnectorRow = GiveableApp & {
  /** What the Bot's apps read says of it, where it lists it. */
  access?: AppAccess;
  /** Whether the Bot may use it now, as the server last said. */
  granted: boolean;
  /** Given by an admin: drawn on and locked, since taking it away is the admin's. */
  locked: boolean;
};

/**
 * Your connectors on your own Bot, one switch each: what you could give it (`listGiveableApps`), and
 * then anything you already gave it that no longer is (an account you disconnected since, a
 * connector an admin closed to owners), so it can still be switched off. The one list for every
 * place that draws these switches: the Bot's Connectors page here and Bot settings' Plugins page
 * (`bot-settings/bot-plugins.tsx`).
 */
export function yourConnectorRows(
  giveable: readonly GiveableApp[],
  held: readonly AppAccess[],
): YourConnectorRow[] {
  const states = new Map(held.map((app) => [app.key, app]));
  const giveableKeys = new Set(giveable.map((app) => app.key));
  const row = (app: GiveableApp, access?: AppAccess): YourConnectorRow => {
    const granted = access?.granted ?? false;
    return {
      ...app,
      access,
      granted,
      locked: granted && !access?.givenByOwner,
    };
  };
  return [
    ...giveable.map((app) => row(app, states.get(app.key))),
    ...held
      .filter((app) => app.givenByOwner && !giveableKeys.has(app.key))
      .map((app) => row(app, app)),
  ];
}

/**
 * Whether a Bot draws a switch for each of your connectors: only your own Bot, and never in the
 * personal edition, where every Bot has every connector you connect. Undefined until the edition is
 * known, so the personal edition never draws a switch for a moment.
 */
export function useYourConnectorSwitches(
  agent: Pick<AgentProfile, "mine">,
): boolean | undefined {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  if (!agent.mine) return false;
  if (!readSettled(capabilities)) return undefined;
  return capabilities.data?.edition !== "personal";
}

/** "your Gmail" for a connector on your own account, or its bare name for a shared one. */
export function yoursSaid(app: Pick<GiveableApp, "account" | "displayName">) {
  return app.account === "personal"
    ? `your ${app.displayName}`
    : app.displayName;
}

/**
 * One connector's switch on your own Bot, with its own write: pressing it leaves every other app's
 * switch as it was. Giving a Bot an app changes what it can reach, so the switch shows the pressed
 * place while the server has not answered, and the server's answer once it has; a refusal puts it
 * back, and the section says why. The same give and take back as a connector's Bot access page
 * (`connections/connector-pages.tsx`), and the chat card's Allow.
 */
export function BotAppSwitch({
  agentId,
  app,
  granted,
  locked,
  label,
  onPress,
  onRefused,
}: {
  agentId: string;
  app: string;
  /** What the server last said. */
  granted: boolean;
  locked: boolean;
  label: string;
  onPress: () => void;
  onRefused: (error: Error) => void;
}) {
  const give = useMutation(giveBotAppMutationOptions(queryClient));
  const takeBack = useMutation(takeBackBotAppMutationOptions(queryClient));
  const pending = give.isPending || takeBack.isPending;
  return (
    <Switch
      aria-label={label}
      checked={give.isPending ? true : takeBack.isPending ? false : granted}
      disabled={pending || locked}
      onCheckedChange={(next) => {
        onPress();
        const variables = { agentId, app };
        if (next) give.mutate(variables, { onError: onRefused });
        else takeBack.mutate(variables, { onError: onRefused });
      }}
    />
  );
}

/**
 * Your skills, one switch each. Only on your own Bot: the server lets a person put a skill on a Bot
 * they own when the skill is their own or granted to a team they are in, and neither half alone is
 * enough.
 *
 * WHICH SKILLS ARE YOURS COMES FROM THE SKILLS LIST (`listSkills`, its `usableOnYourBots`); WHETHER THIS BOT CARRIES ONE, FROM THE BOT'S OWN
 * GRANTS (listBotGrants, the read "What it can use" draws from too). That read is
 * where the personal edition gives a Bot every skill the first time it is listed, so it is what
 * gives a Bot made a moment ago its skills. The skills page, read alongside it or earlier, still said
 * the Bot had none, and every switch was drawn off until the page was opened again.
 */
function YourSkills({ agentId }: { agentId: string }) {
  const page = useQuery(skillListQueryOptions());
  const held = useQuery(agentPluginsQueryOptions(agentId));
  const me = useQuery(currentUserQueryOptions()).data;
  /*
   * THE NEW DESIGN, ON A SERVER WHERE YOUR SKILLS REACH YOUR BOTS (`skillsReachEveryBot`): a skill of
   * your own is on for this Bot unless it was switched off here, granted or not, since your own
   * conversations with it offer it either way (the server's run, `switchedOffOn`). Switching it off is
   * a real off, for you too. Today's design, and an older server, draw the Bot's grants as before.
   */
  const redesign = useRedesign();
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const reach = redesign && capabilities.data?.skillsReachEveryBot === true;
  // The last switch the server refused, said once for the section. Each switch writes on its own.
  const [error, setError] = useState<Error | null>(null);
  const skills = (page.data ?? []).filter((skill) => skill.usableOnYourBots);
  const carried = new Set((held.data?.skills ?? []).map((skill) => skill.slug));
  const reaches = (skill: Skill) =>
    reach &&
    me !== undefined &&
    skill.ownerUserId === me?.id &&
    !(skill.switchedOffOn ?? []).includes(agentId);
  // The section below reads what it holds too, and says once that OpenBot is holding off.
  if (held.data === undefined && isHeld(held.error)) return null;
  return (
    <PageSection
      count={page.data && held.data ? skills.length : undefined}
      description={
        reach
          ? "Your skills reach every Bot of yours. Switch one off to keep it off this Bot, in your own conversations too. Type / in a conversation to run one."
          : "Turn on a skill to use it with this Bot. Type / in a conversation to run it."
      }
      title="Your skills"
    >
      {error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}
      {page.isPending ? (
        <NotReadYet
          className="mt-4"
          loading="Loading your skills"
          read={page}
          rows={2}
          said={SKILLS_UNREAD}
        />
      ) : held.isPending ? (
        <NotReadYet
          className="mt-4"
          loading="Loading your skills"
          read={held}
          rows={2}
          said={SKILLS_UNREAD}
        />
      ) : page.error || held.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure([page.error, held.error], SKILLS_UNREAD)}
        </p>
      ) : skills.length === 0 ? (
        <PageEmpty
          action={
            <Button
              render={(props) => <Link {...props} to="/skills" />}
              size="sm"
              variant="outline"
            >
              <IconPlus />
              Write a skill
            </Button>
          }
          icon={IconBox}
          title="No skills yet"
        >
          Skills you write, and skills an admin gives your team, show up here.
        </PageEmpty>
      ) : (
        <PageRows>
          {skills.map((skill, index) => (
            <Fragment key={skill.slug}>
              {index > 0 ? <Separator /> : null}
              <Item size="sm">
                {/* By its title, as What it can use names it below; the section says how to run it. */}
                <ItemContent>
                  <ItemTitle>{skill.title}</ItemTitle>
                  <ItemDescription>{skill.summary}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <SkillSwitch
                    agentId={agentId}
                    carried={carried.has(skill.slug) || reaches(skill)}
                    label={skill.title}
                    onPress={() => setError(null)}
                    onRefused={setError}
                    slug={skill.slug}
                  />
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}

/**
 * One skill's switch on Your skills, with its own write: pressing it leaves every other skill's
 * switch as it was. It shows the pressed place dimmed until the server answers, and goes back with
 * the section saying why when the server refuses.
 */
function SkillSwitch({
  agentId,
  slug,
  carried,
  label,
  onPress,
  onRefused,
}: {
  agentId: string;
  slug: string;
  /** What the server last said. */
  carried: boolean;
  label: string;
  onPress: () => void;
  onRefused: (error: Error) => void;
}) {
  const grant = useMutation(setPluginGrantMutationOptions(queryClient));
  return (
    <Switch
      aria-label={label}
      checked={
        grant.isPending ? (grant.variables?.granted ?? carried) : carried
      }
      disabled={grant.isPending}
      onCheckedChange={(granted) => {
        onPress();
        grant.mutate(
          { agentId, granted, kind: "skill", ref: slug },
          { onError: onRefused },
        );
      }}
    />
  );
}

/**
 * What is missing for one app on a shared Bot, where the page already says the Bot is shared and
 * who gives it apps: switched off, or not given to this Bot. The chat card, with no page around it,
 * says the whole sentence instead (`appAccessSentence`).
 */
function missingOnSharedBot(app: AppAccess): string {
  return app.state === "disabled"
    ? `${app.displayName} isn't turned on yet.`
    : `This Bot hasn't been given ${app.displayName} yet.`;
}

/**
 * Everything this Bot holds, read from the same snapshot a run is offered, and what each app is for
 * the person looking.
 *
 * READ-ONLY FOR GRANTS, NOT FOR THE PERSON'S OWN PART. Apps are granted by an administrator, who gets
 * a link to where that is decided — or, on a Bot you own, by you, under Your connectors above. But a Bot that holds Gmail is no use to somebody who has not
 * connected their Gmail, and this list used to say "Gmail · 4 tools" to everybody alike — so each
 * app now says what it is for the person reading (listBotApps) with the one
 * thing they can do about it: Connect, Reconnect, Request access, or Requested. The state is the
 * server's and is drawn as it comes; see `AppAccessAction`.
 *
 * ADMINISTRATORS SEE THEIR OWN STATE HERE TOO, AND NOBODY ELSE'S. The app-access read answers for
 * whoever is asking, exactly as the connections read does, so this cannot become a list of who has
 * connected what.
 */
function Granted({
  agentId,
  kind,
  mine,
}: {
  agentId: string;
  /** Which half of what it holds: its apps (on its Apps page) or its skills (on its Skills page). */
  kind: "apps" | "skills";
  mine: boolean;
}) {
  const me = useQuery(currentUserQueryOptions()).data;
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const edition = capabilities.data?.edition ?? "team";
  // Your own skills reach your Bots (YourSkills above): said so beside what the Bot has.
  const reach =
    useRedesign() && capabilities.data?.skillsReachEveryBot === true;
  const plugins = useQuery(agentPluginsQueryOptions(agentId));
  // Only on the Apps page: the Skills page draws no app, and this read can wait on the app
  // directory, so the skills waited for it for nothing. A query that is not enabled stays pending.
  const apps = useQuery({
    ...botAppsQueryOptions(agentId),
    enabled: kind === "apps",
  });
  // Apps open: the Bot's owner gives it apps, and nobody is told to ask an admin for that.
  const knownOpen = useOpenApps(agentId);
  const open = knownOpen ?? null;
  // A Bot nobody owns: only an admin gives it apps and skills, and no sentence names its owner.
  const knownOwnerless = useOwnerless(agentId);
  const ownerless = knownOwnerless === true && edition === "team";
  /*
   * Who a member is told to go to, read only once one of the rows says only an admin can take the
   * step, and only once it is known the person is not an admin themselves, and whether apps are open.
   * On a Bot nobody owns, the empty page says only an admin can give it some, and names them too.
   */
  const admins = useOrganizationAdmins(
    me !== undefined &&
      knownOpen !== undefined &&
      ((ownerless && !isOrganizationAdmin(me?.role)) ||
        (kind === "apps" &&
          (apps.data ?? []).some((app) =>
            namesAnAdmin(
              app,
              edition,
              isOrganizationAdmin(me?.role),
              open,
              ownerless,
            ),
          ))),
  );
  /*
   * Both on the Apps page, so no row is drawn without its state and then redrawn with one a moment
   * later; and the edition, so the personal edition never shows the team edition's empty state first;
   * and whether anybody owns the Bot, so its owner is never named for a moment.
   */
  if (
    plugins.isPending ||
    (kind === "apps" && apps.isPending) ||
    capabilities.isPending ||
    knownOwnerless === undefined
  )
    return null;
  if (!plugins.data) {
    return (
      <p className="mt-6 text-destructive text-sm" role="alert">
        {loadFailure(
          plugins.error,
          "Couldn't load what this Bot can use. Try again in a moment.",
        )}
      </p>
    );
  }
  const admin = isOrganizationAdmin(me?.role);
  const tools = connectorTools(plugins.data);
  const states = apps.data ?? [];
  /*
   * Every app the Bot holds a grant for, by the app's own name, and then any connector the grant
   * snapshot names that the app-access read did not — which is none on a healthy deployment, and
   * keeps a row from vanishing on one where the second read failed.
   */
  const described = new Set(states.map((app) => app.key));
  const rest =
    kind === "apps"
      ? [...tools.entries()].filter(([key]) => !described.has(key))
      : [];
  const shownStates = kind === "apps" ? states : [];
  const skills = kind === "skills" ? plugins.data.skills : [];
  const count = shownStates.length + rest.length + skills.length;
  /** The section's description says the Bot is shared and who gives it apps (below). */
  const saysShared = kind === "apps" && ownerless && !admin && count > 0;
  return (
    <PageSection
      description={
        kind !== "apps"
          ? reach && mine
            ? "These are the skills it has for everyone who uses it. In your own conversations it also has your skills above that are on."
            : "These are the skills this Bot can use. It can't use skills outside this list."
          : saysShared
            ? /*
               * A Bot nobody owns, to a member: whose it is and why only an admin gives it apps,
               * said as its card and rows say it, with the admins named. FOUND IN THE END-TO-END
               * RUN: a shared Bot that already held apps said none of it here. With none, its empty
               * state says it instead.
               */
              `${withAdmins(SHARED_BOT_APPS, admins)} You can give your own Bot access to connectors.`
            : "Review the connectors this Bot can use and check which accounts you still need to connect."
      }
      count={count}
      title={kind === "apps" ? "Connectors it can use" : "Skills it has"}
    >
      {kind === "apps" && apps.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            apps.error,
            "Couldn't check whether these connectors are ready for you. Try again in a moment.",
          )}
        </p>
      ) : null}
      {count === 0 && kind === "skills" ? (
        <PageEmpty icon={IconBox} title="No skills yet">
          {ownerless
            ? admin
              ? "An admin gives it skills."
              : withAdmins("Only an admin can give it skills.", admins)
            : mine
              ? "Turn one on under Your skills, or write one on the Skills page."
              : "The Bot's owner or an admin gives it skills."}
        </PageEmpty>
      ) : count === 0 ? (
        <PageEmpty icon={IconApps} title="No connectors yet">
          {/*
           * The personal edition has no Your connectors and no admin: every Bot gets every app you
           * connect, so the one way in is the Connectors page.
           */}
          {edition === "personal" ? (
            <>
              Connect an account on <ConnectorsPageLink />.
            </>
          ) : ownerless ? (
            /*
             * Nobody owns it, so nobody but an admin can give it one, apps open or not: said as the
             * card and its rows say it (`SHARED_BOT_APPS`), with the admins named to a member.
             */
            `${admin ? SHARED_BOT_APPS : withAdmins(SHARED_BOT_APPS, admins)} Until then this Bot can only talk with you.`
          ) : open && mine ? (
            "Give it one under Your connectors. Until then this Bot can only talk with you."
          ) : open ? (
            "Its owner can give it some. Until then this Bot can only talk with you."
          ) : mine ? (
            "Give it one under Your connectors, or ask an admin. Until then this Bot can only talk with you."
          ) : (
            "An admin has to give it some. Until then this Bot can only talk with you."
          )}
        </PageEmpty>
      ) : (
        <PageRows>
          {shownStates.map((app, index) => {
            const labels = tools.get(app.key) ?? [];
            return (
              <Fragment key={app.key}>
                {index > 0 ? <Separator /> : null}
                <Item data-app={app.key} data-state={app.state} size="sm">
                  <ItemMedia variant="icon">
                    <PluginLogo
                      appId={app.key}
                      logo={app.logo}
                      name={app.displayName}
                    />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{app.displayName}</ItemTitle>
                    {/*
                     * Unclamped: the sentence ends on who can fix it, and two lines at a phone's
                     * width cut exactly that off.
                     */}
                    <ItemDescription className="line-clamp-none">
                      {app.state === "ready"
                        ? [appAccessSentence(app, undefined, edition, admin)]
                            .concat(labels.length > 0 ? [toolList(labels)] : [])
                            .join(" ")
                        : saysShared && app.restrictedBy === "bot_ownerless"
                          ? /*
                             * Said once: the section above says the Bot is shared and who gives
                             * it apps, so the row says only what is missing for this app.
                             */
                            missingOnSharedBot(app)
                          : appAccessSentence(
                              app,
                              undefined,
                              edition,
                              admin,
                              admins,
                              open,
                              ownerless,
                            )}
                    </ItemDescription>
                  </ItemContent>
                  {/* A line of their own while a request's note is open under the row. */}
                  <ItemActions className="has-data-[slot=request-note]:basis-full">
                    {app.state === "ready" ? (
                      <>
                        <ToolCount count={labels.length} />
                        {/* Somebody else's shared Bot on your own account: Allow it now. */}
                        {app.asksFirst ? (
                          <AppAccessAction access={app} agentId={agentId} />
                        ) : null}
                      </>
                    ) : (
                      <AppAccessAction access={app} agentId={agentId} />
                    )}
                    {admin ? (
                      <ManageLink
                        agentId={agentId}
                        appKey={app.key}
                        title={app.displayName}
                      />
                    ) : null}
                  </ItemActions>
                </Item>
              </Fragment>
            );
          })}
          {rest.map(([key, labels], index) => (
            <Fragment key={key}>
              {shownStates.length + index > 0 ? <Separator /> : null}
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>{connectorName(key)}</ItemTitle>
                  <ItemDescription>{toolList(labels)}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <ToolCount count={labels.length} />
                  {admin ? (
                    <ManageLink
                      agentId={agentId}
                      appKey={key}
                      title={connectorName(key)}
                    />
                  ) : null}
                </ItemActions>
              </Item>
            </Fragment>
          ))}
          {skills.map((skill, index) => (
            <Fragment key={skill.slug}>
              {shownStates.length + rest.length + index > 0 ? (
                <Separator />
              ) : null}
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>{skill.title}</ItemTitle>
                  <ItemDescription>{skill.summary}</ItemDescription>
                </ItemContent>
                <ItemActions>
                  <span className="text-muted-foreground text-sm">Skill</span>
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}

/** The first few tool labels, and how many more. */
function toolList(labels: string[]): string {
  return `${labels.slice(0, 4).join(", ")}${labels.length > 4 ? ` and ${labels.length - 4} more` : ""}`;
}

function ToolCount({ count }: { count: number }) {
  return (
    <span className="text-muted-foreground text-sm tabular-nums">
      {count} {count === 1 ? "tool" : "tools"}
    </span>
  );
}

/**
 * Where an administrator decides which of the app's tools this Bot holds.
 *
 * A CHEVRON OF ITS OWN RATHER THAN THE WHOLE ROW. The row used to be the link, which was right while
 * it held nothing else; now it can hold Connect or Request access, and a button inside a link is two
 * controls answering one click. The destination is unchanged.
 */
function ManageLink({
  agentId,
  appKey,
  title,
}: {
  agentId: string;
  appKey: string;
  title: string;
}) {
  const paths = useManagePaths();
  return (
    <Button
      aria-label={`Manage ${title} on this Bot`}
      render={<Link {...paths.pluginBot(appKey, agentId)} />}
      size="icon-sm"
      variant="ghost"
    >
      <IconChevronRight className="size-4 text-muted-foreground" />
    </Button>
  );
}
