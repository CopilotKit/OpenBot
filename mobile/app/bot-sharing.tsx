import { Redirect, router, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { useState } from "react";
import { Share, View } from "react-native";
import { ORGANIZATION_ID } from "../src/api";
import { listBotApps } from "../src/api/generated/bot-grants/bot-grants";
import { updateBot } from "../src/api/generated/bots/bots";
import { getAppsSetting } from "../src/api/generated/organization-settings/organization-settings";
import {
  createSharedUseRequest,
  getBotSharedUse,
} from "../src/api/generated/shared-use/shared-use";
import {
  assignTeamBot,
  unassignTeamBot,
  unpublishTeamBot,
} from "../src/api/generated/team-bots/team-bots";
import {
  type AppAccess,
  appAccessOf,
  ownAccountsWords,
} from "../src/app-access";
import { authClient, serverUrl } from "../src/auth";
import {
  assignChoices,
  assignmentName,
  audienceSummary,
  botUpdate,
  mayChangeVisibility,
  mayPublish,
  publishedTo,
  teamOfValue,
  teamValue,
  visibilityChoices,
  visibilitySentence,
} from "../src/bot-settings";
import {
  ChoiceList,
  Notice,
  Row,
  Rows,
  ScrollScreen,
  Section,
  Text,
} from "../src/components";
import { TeamPicker } from "../src/components/team-picker";
import { IconLink, IconPlus, IconUsersGroup } from "../src/icons";
import { queries } from "../src/queries";
import { useTeamsNamed } from "../src/teams";
import { useAction } from "../src/use-action";
import { useBotContext } from "../src/use-bot-context";
import { useLoad } from "../src/use-load";
import { usePull } from "../src/use-pull";

/**
 * Where somebody it is published to starts a private conversation with it, naming the organization
 * the Bot is in so it opens there for somebody working in another of theirs. The same link as the web
 * app's and the server's (shared/bot-link.ts `botLinkPath`); keep them alike.
 *
 * On the address people open the OpenBot at, as the server names it (`appUrl` on `deployment`):
 * the phone talks to OpenBot Cloud's address for programs (api.open.bot), which nobody opens in a
 * browser, and people open my.open.bot. A server older than `appUrl` leaves the phone's own.
 */
const botLink = (
  botId: string,
  organizationId: string | undefined,
  appUrl: string | undefined,
) => {
  const query = new URLSearchParams({ agent: botId });
  if (organizationId) query.set("organization", organizationId);
  return `${appOriginOf(appUrl) ?? serverUrl}/channel/new?${query.toString()}`;
};

/** The origin of the server's `appUrl`, or undefined for none or one that isn't a web address. */
function appOriginOf(appUrl: string | undefined): string | undefined {
  if (!appUrl) return undefined;
  try {
    const url = new URL(appUrl);
    return url.protocol === "https:" || url.protocol === "http:"
      ? url.origin
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Who can use a Bot, as the web app's Sharing page: who it is published to (everyone in the
 * organization, or named people and teams), its link, and, for an admin, whose Bots list it is pinned
 * to. Each person's conversations with it are private. Then its visibility, and, where the
 * organization's apps are locked down, what that means for the shared app accounts it uses.
 */
export default function BotSharingScreen() {
  const { botId = "" } = useLocalSearchParams<{ botId: string }>();
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session && botId);
  const context = useBotContext(signedIn);
  const action = useAction();
  const bot = useLoad(queries.bot(botId), signedIn);
  // The organization the Bot is in, which its link names.
  const organizations = useLoad(queries.organizations(), signedIn).data;
  // Where people open this OpenBot, which its link is written on.
  const appUrl = useLoad(queries.deployment(), signedIn).data?.appUrl;
  const value = bot.data?.bot;
  const published = useLoad(queries.botPublication(botId), signedIn);
  const [assigning, setAssigning] = useState(false);
  // The teams it is published or assigned to, each read by itself for its name: not every team in the organization.
  const named = useTeamsNamed(
    [
      ...(published.data?.teams ?? []),
      ...(published.data?.assignedGroups ?? []).flatMap((group) => {
        const teamId = teamOfValue(group);
        return teamId ? [teamId] : [];
      }),
    ],
    signedIn,
  );
  // Only the Bot's owner or an admin may read its shared accounts: whoever may manage it.
  const shared = useLoad(
    {
      queryKey: ["bots", botId, "sharedUse"],
      queryFn: async () => {
        const setting = await getAppsSetting(ORGANIZATION_ID);
        if (!setting.lockedDown) return null;
        return getBotSharedUse(ORGANIZATION_ID, botId);
      },
    },
    signedIn && Boolean(value?.canManage) && !context.personal,
  );
  /*
   * Which of its apps each person it reaches uses on their own account, asked first (`ownAccountsWords`), for its
   * owner or an admin, as the web app's Sharing page says it. Every page of its apps.
   */
  const ownApps = useLoad(
    {
      queryKey: ["bots", botId, "apps"],
      queryFn: async () => {
        const apps: AppAccess[] = [];
        let cursor: string | undefined;
        const seen = new Set<string>();
        do {
          const page = await listBotApps(ORGANIZATION_ID, botId, {
            limit: 100,
            ...(cursor ? { cursor } : {}),
          });
          apps.push(...page.apps.map(appAccessOf));
          if (cursor) seen.add(cursor);
          cursor = page.nextCursor ?? undefined;
        } while (cursor && !seen.has(cursor));
        return apps;
      },
    },
    signedIn && (Boolean(value?.mine) || context.admin) && !context.personal,
  );
  const pull = usePull(
    bot.refresh,
    published.refresh,
    shared.refresh,
    ownApps.refresh,
  );
  if (!session && !isPending) return <Redirect href="/" />;
  if (!value || published.data === undefined)
    return (
      <ScrollScreen>
        <Notice message={bot.error || published.error} />
      </ScrollScreen>
    );

  const teamBot = published.data ?? undefined;
  const teamList = named;
  const choices = visibilityChoices(context.organizationName);
  // "Everyone in Acme", as the visibility choice says it.
  const everyone = choices[1]?.label ?? "";
  // Unknown while OpenBot's answer loads: the choice waits for it (`botChangesTaken`).
  const partial = context.partialBotChanges;
  const setVisibility = (visibility: "private" | "public") => {
    if (visibility === value.visibility || partial === undefined) return;
    void action.run("visibility", async () => {
      await updateBot(
        ORGANIZATION_ID,
        botId,
        botUpdate(value, { visibility }, partial),
      );
      await Promise.all([bot.refresh(), shared.refresh()]);
    });
  };
  const unpublish = () =>
    void action.run("unpublish", async () => {
      await unpublishTeamBot(ORGANIZATION_ID, botId);
      await published.refresh();
    });
  const assign = (group: string, remove = false) =>
    void action.run(`assign:${group}`, async () => {
      await (remove ? unassignTeamBot : assignTeamBot)(
        ORGANIZATION_ID,
        botId,
        group,
      );
      await Promise.all([published.refresh(), shared.refresh()]);
    });
  const ask = (serverId: string) =>
    void action.run(`ask:${serverId}`, async () => {
      await createSharedUseRequest(ORGANIZATION_ID, {
        botId,
        serverId,
        reason: "publish",
      });
      await shared.refresh();
    });
  const apps = shared.data?.apps ?? [];
  const waiting = new Set(
    (shared.data?.pending ?? []).map((request) => request.serverId),
  );
  const assigned = teamBot?.assignedGroups ?? [];
  const ownAccounts = ownAccountsWords(ownApps.data ?? []);

  return (
    <ScrollScreen refreshing={pull.refreshing} onRefresh={pull.onRefresh}>
      <Text tone="muted" className="px-1 text-sm">
        Choose who can use this Bot. Each person's conversations with it are
        private.
      </Text>
      <Notice
        message={action.error || bot.error || published.error || shared.error}
      />
      {ownAccounts ? (
        <Text tone="muted" className="px-1 text-sm">
          {ownAccounts}
        </Text>
      ) : null}
      <Section title="Published">
        {teamBot ? (
          <Rows>
            <Row
              icon={IconUsersGroup}
              title={publishedTo(teamBot, teamList)}
              description={
                teamBot.visibleToTeam
                  ? "Each person's conversations with it are private."
                  : "Other people can't see it until it has a real name and a description."
              }
              trailing={
                value.mine ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    isDisabled={Boolean(action.busy)}
                    onPress={unpublish}
                  >
                    Unpublish
                  </Button>
                ) : undefined
              }
            />
            <Row
              icon={IconLink}
              title="Link"
              description="Opens a private conversation with it."
              trailing={
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() =>
                    void Share.share({
                      message: botLink(botId, organizations?.currentId, appUrl),
                    })
                  }
                >
                  Share link
                </Button>
              }
            />
          </Rows>
        ) : (
          <Rows iconless>
            {value.visibility === "public" ? (
              // Public: who can use it, said once. Never "not published" beside "public".
              <Row
                title={`${everyone} can use it`}
                description="It's public."
              />
            ) : (
              <Row
                title="Not published"
                // Bot Admin can share it without publishing it, which the phone isn't told.
                description={
                  value.mine && !value.viewerAccess
                    ? "Only you can use it."
                    : undefined
                }
              />
            )}
          </Rows>
        )}
      </Section>
      {mayPublish(value) ? (
        <Section title={teamBot ? "Who it is published to" : "Publish"}>
          <Text tone="muted" className="px-1 text-sm">
            {value.visibility === "public"
              ? "It's public already. Publish it to get a link to share."
              : "The people and teams you publish it to can use it. You can unpublish at any time."}
          </Text>
          <Rows>
            <Row
              icon={IconUsersGroup}
              title="Audience"
              description={audienceSummary(
                teamBot,
                value.visibility === "public",
              )}
              onPress={() =>
                router.push({ pathname: "/bot-publish", params: { botId } })
              }
            />
          </Rows>
        </Section>
      ) : null}
      {context.admin && teamBot ? (
        <Section title="Assigned to">
          <Text tone="muted" className="px-1 text-sm">
            Pins this Bot at the top of the Bots list for everyone in a team, or
            for everyone in the organization.
          </Text>
          <Rows>
            {assigned.map((group) => {
              const name = assignmentName(group, teamList);
              return (
                <Row
                  key={group}
                  icon={IconUsersGroup}
                  title={name}
                  trailing={
                    <Button
                      size="sm"
                      variant="secondary"
                      isDisabled={Boolean(action.busy)}
                      accessibilityLabel={`Remove ${name}`}
                      onPress={() => assign(group, true)}
                    >
                      Remove
                    </Button>
                  }
                />
              );
            })}
            <Row
              icon={IconPlus}
              title="Assign to a team or everyone"
              description={
                assigned.length === 0 ? "Not assigned to anyone." : undefined
              }
              chevron={false}
              onPress={() => setAssigning((now) => !now)}
            />
          </Rows>
          {/*
           * Everyone, or a team found by its name, a page at a time: however many teams the organization has, only
           * what the admin asks for is read.
           */}
          {assigning ? (
            <View className="gap-2">
              <Text tone="muted" className="px-1 text-sm">
                It's pinned at the top of their Bots list, and they can't hide
                it.
              </Text>
              {assignChoices(assigned, []).length ? (
                <Rows>
                  {assignChoices(assigned, []).map((choice) => (
                    <Row
                      key={choice.value}
                      icon={IconUsersGroup}
                      title={choice.label}
                      chevron={false}
                      onPress={
                        action.busy ? undefined : () => assign(choice.value)
                      }
                    />
                  ))}
                </Rows>
              ) : null}
              <TeamPicker
                enabled={signedIn}
                disabled={Boolean(action.busy)}
                leftOut={
                  new Set(
                    assigned.flatMap((group) => {
                      const teamId = teamOfValue(group);
                      return teamId ? [teamId] : [];
                    }),
                  )
                }
                onPick={(team) => assign(teamValue(team.id))}
              />
            </View>
          ) : null}
        </Section>
      ) : null}
      <Section title="Visibility">
        {mayChangeVisibility(value) ? (
          <ChoiceList
            label="Who can see it"
            options={choices}
            value={value.visibility}
            disabled={partial === undefined || Boolean(action.busy)}
            onChange={setVisibility}
          />
        ) : (
          <Rows iconless>
            <Row
              title={
                choices.find((choice) => choice.value === value.visibility)
                  ?.label ?? ""
              }
            />
          </Rows>
        )}
        <Text tone="muted" className="px-1 text-sm">
          {visibilitySentence(value, teamBot, context.organizationName)}
        </Text>
      </Section>
      {apps.length > 0 ? (
        <Section title="Shared accounts">
          {context.admin
            ? apps.map((app) => (
                <Text key={app.serverId} tone="muted" className="px-1 text-sm">
                  Everyone who can use this Bot can use the shared {app.title}{" "}
                  account.
                </Text>
              ))
            : apps.map((app) =>
                waiting.has(app.serverId) ? (
                  <Text
                    key={app.serverId}
                    tone="muted"
                    className="px-1 text-sm"
                  >
                    Waiting for an admin to approve the shared {app.title}{" "}
                    account.
                  </Text>
                ) : app.covered ? null : (
                  <Notice
                    key={app.serverId}
                    tone="warning"
                    message={`This Bot can't use the shared ${app.title} account until an admin approves who can use the Bot.`}
                    action={
                      <Button
                        size="sm"
                        variant="secondary"
                        isDisabled={Boolean(action.busy)}
                        onPress={() => ask(app.serverId)}
                      >
                        Request approval
                      </Button>
                    }
                  />
                ),
              )}
        </Section>
      ) : null}
    </ScrollScreen>
  );
}
