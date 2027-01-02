import { appKey } from "@openbot/shared/audit-filters";
import { useQuery } from "@tanstack/react-query";
import { useBot } from "@/components/bot-profile/use-bot-reads";
import {
  IconBrandGithub,
  IconBrandGoogleDrive,
  IconBrandSlack,
  IconBriefcase,
  IconCalendarTime,
  IconMail,
  IconStack2,
} from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  AppAccessAction,
  appAccessSentence,
  namesAnAdmin,
  useOpenApps,
  useOwnerless,
} from "@/components/plugins/app-access-action";
import { ConnectorTile } from "@/components/plugins/connector-tile";
import type { BundledMark } from "@/components/plugins/plugin-logo";
import type { SidePanel } from "@/components/redesign-shell/side-panel/side-panel";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { type AppAccess, botAppQueryOptions } from "@/lib/app-access/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { loadFailure } from "@/lib/load-failure";
import { useOrganizationAdmins } from "@/lib/organizations/queries";
import { CONNECTOR_VIEW } from "./address";
import { BOT_SETTINGS_PANEL, type BotAt } from "./open-bot-settings";

/*
 * ONE CONNECTOR, FOR ONE BOT, AS A PAGE OF BOT SETTINGS (the design's `ws:connector`). A row of the
 * Plugins page's Add connector opens it, as every row with a chevron opens something: the row names
 * the step ("Gmail, Allow access"), and this page says why and holds the button that takes it. The
 * press that gives, connects or asks is never the row's own, so a press meant to look never changes
 * what the Bot can reach.
 *
 * The sentence and the button are the ones every other place draws for an app on a Bot
 * (`appAccessSentence`, `AppAccessAction`, as the chat card and today's Bot page draw them), so the
 * give, the sign-in, the key form and the request keep one set of rules.
 */

/**
 * THE DESIGN'S LINE GLYPHS FOR THE SERVICES IT DRAWS, where the icon set has them: a Bot's Plugins
 * list draws every connector as a monochrome line glyph (the prototype's catalogue: `Mail01` for
 * Gmail, `Calendar03`, `Briefcase01` for Salesforce, `Layers01` for Linear, and the Google Drive,
 * Slack and GitHub glyphs). Any other connector keeps its own mark.
 */
const LINE_MARKS = new Map<string, BundledMark>([
  ["gmail", IconMail],
  ["googlecalendar", IconCalendarTime],
  ["salesforce", IconBriefcase],
  ["linear", IconStack2],
  ["googledrive", IconBrandGoogleDrive],
  ["slack", IconBrandSlack],
  ["github", IconBrandGithub],
]);

/** The design's line glyph for a connector, by its key, else its name; undefined where it has none. */
export function lineMark(key: string, name: string): BundledMark | undefined {
  return LINE_MARKS.get(appKey(key)) ?? LINE_MARKS.get(appKey(name));
}

/** A connector's mark on a Bot's Plugins rows and its page: the line glyph, else its own mark. */
export function PluginsMark({
  appId,
  logo,
  name,
}: {
  appId: string;
  logo: string | null;
  name: string;
}) {
  return (
    <ConnectorTile
      appId={appId}
      logo={lineMark(appId, name) ?? logo}
      look="glyph"
      name={name}
    />
  );
}

/** Open one connector's page for the Bot, over its Plugins page. */
export function openBotConnector(
  panel: SidePanel,
  at: BotAt,
  key: string,
  title: string,
) {
  panel.open(
    {
      name: BOT_SETTINGS_PANEL,
      view: { screen: CONNECTOR_VIEW, arg: key },
      chat: at.chatId,
      bot: at.botId,
    },
    title,
    <BotConnectorPage appKey={key} at={at} />,
  );
}

/** The connector as it stands for this person on this Bot: why, and the one step that changes it. */
export function BotConnectorPage({
  at,
  appKey,
}: {
  at: BotAt;
  appKey: string;
}) {
  const bot = useBot(at.botId);
  const read = useQuery(botAppQueryOptions(at.botId, appKey));
  const edition =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition ?? "team";
  const me = useQuery(currentUserQueryOptions());
  const admin = isOrganizationAdmin(me.data?.role);
  const knownOpen = useOpenApps(at.botId);
  const open = knownOpen ?? null;
  const knownOwnerless = useOwnerless(at.botId);
  const ownerless = knownOwnerless ?? false;
  const admins = useOrganizationAdmins(
    me.isSuccess &&
      knownOpen !== undefined &&
      knownOwnerless !== undefined &&
      read.data !== undefined &&
      namesAnAdmin(read.data, edition, admin, open, ownerless),
  );
  if (read.isPending || bot.isPending) return null;
  return (
    <div className="bot-settings" data-page={CONNECTOR_VIEW}>
      <div className="bot-settings-section">
        {read.error ? (
          <p className="text-page-danger text-sm" role="alert">
            {loadFailure(
              read.error,
              "Couldn't load this connector. Try again in a moment.",
            )}
          </p>
        ) : (
          <PageSection title={bot.data?.name ?? "This Bot"}>
            <PageRows>
              <ConnectorStep
                agentId={at.botId}
                app={read.data}
                sentence={appAccessSentence(
                  read.data,
                  bot.data?.name,
                  edition,
                  admin,
                  admins,
                  open,
                  ownerless,
                )}
              />
            </PageRows>
          </PageSection>
        )}
      </div>
    </div>
  );
}

function ConnectorStep({
  agentId,
  app,
  sentence,
}: {
  agentId: string;
  app: AppAccess;
  sentence: string;
}) {
  return (
    <Item data-app={app.key} data-bot-connector="" size="sm">
      <ItemMedia>
        <PluginsMark appId={app.key} logo={app.logo} name={app.displayName} />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{app.displayName}</ItemTitle>
        {/* Unclamped: the sentence ends on who can take the step. */}
        <ItemDescription className="line-clamp-none">
          {sentence}
        </ItemDescription>
      </ItemContent>
      {/* A line of its own while a request's note is open under the row. */}
      <ItemActions className="has-data-[slot=request-note]:basis-full">
        <AppAccessAction access={app} agentId={agentId} />
      </ItemActions>
    </Item>
  );
}
