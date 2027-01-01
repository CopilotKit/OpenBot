import { CONNECTORS_PAGE } from "@openbot/shared/connectors-page";
import { dateTimeFormat, formatDate } from "@openbot/shared/time-text";
import {
  type Icon,
  IconAlertTriangle,
  IconBrain,
  IconBrowser,
  IconCircleCheck,
  IconDeviceDesktop,
  IconFolder,
  IconKey,
  IconLock,
  IconPlug,
  IconWorld,
} from "@/components/icons";
import {
  AppInitial,
  appVendorLogo,
  PluginLogo,
} from "@/components/plugins/plugin-logo";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { useOpenAppPage } from "@/lib/connections/open-app-page";
import { relativeTime } from "@/lib/relative-time";
import { CardBotOrb, cardBotOf, namedBotOf } from "./card-bot";
import { OwnRow, OwnSection } from "./own-rows";
import type { SettingsToolCardProps } from "./registry";
import { openScreen, type SettingsScreenLink } from "./screen-link";
import {
  SettingsChangeCard,
  type SettingsChangeState,
  settingsChangeOf,
} from "./settings-change-card";
import { SettingsReadCard } from "./settings-read-card";

/**
 * `manage_my_connections`, drawn: what the person has connected, and one of those cut off.
 *
 * A `list` is the person's own screens in the conversation, one section each, in the words and rows
 * those screens use: Apps, an app's accounts, AI providers' Your AI, API keys, the Vault's keys and
 * saved logins, and Computer's connected browsers and folders. Only labels: the server sends no
 * key, token or password, and nothing here asks for one. `list_sign_ins` is a Bot's Computer page's
 * Signed in list, and `sign_out_of_site` its Sign out. A change is the shared change card, titled
 * as the screen's own button names the act ("Disconnect Gmail", "Revoke an API key"), with what goes
 * and what it ends, and the screen it lives on. Live and after a reload, from the same output.
 */

type App = {
  id: string;
  name: string;
  connectedAt?: string;
  needsReconnect?: boolean;
};
type Account = { id: string; label: string; isDefault?: boolean };
type Ai = {
  id: string;
  provider: string;
  /** The provider's id ("anthropic"), for its mark. Absent from an older server. */
  providerId?: string;
  model?: string | null;
  isDefault?: boolean;
  ready?: boolean;
};
type ApiKey = {
  id: string;
  name?: string | null;
  createdAt: string;
  expiresAt?: string | null;
  lastUsedAt?: string | null;
};
type VaultKey = {
  id: string;
  provider: string;
  name: string;
  runsBots?: boolean;
};
type SavedLogin = {
  id: string;
  site: string;
  username?: string | null;
  lastUsedAt?: string | null;
};
type Browser = {
  id: string;
  label: string;
  via?: string;
  recording?: boolean;
  /** When it connected. Absent from an older server. */
  connectedAt?: string | null;
  lastUsedAt?: string | null;
};
type Folder = {
  id: string;
  folder: string;
  botId?: string;
  botName: string;
  /** Its Bot's seed and saved finish (null: none chosen); absent from an older server. */
  botAvatarSeed?: string;
  botFinish?: string | null;
};
/** A site a person signed a Bot's browser in to, as the Bot's Computer page lists it. */
type SignIn = { site: string; host?: string; signedInAt?: string };
type Done = { kind: string; label: string; detail?: string | null };
/** What `check_key` found: the app page's Re-check, in its words. */
type KeyCheck = {
  app: { id: string; name: string };
  verified: boolean;
  verifiedAt: string | null;
  /** The read-only action the check spent, or null when the app offers none. */
  checkedWith: string | null;
};

export type ConnectionsOutput = {
  action?: string;
  summary?: string;
  apps?: App[];
  /**
   * The apps added for the person that they haven't connected yet, as their Apps page lists them
   * under Your apps: Not connected, with Connect. Absent from an older server.
   */
  toConnect?: { id: string; name: string }[];
  accounts?: { app: { id: string; name: string }; accounts: Account[] };
  ai?: Ai[];
  apiKeys?: ApiKey[];
  vaultKeys?: VaultKey[];
  savedLogins?: SavedLogin[];
  browsers?: Browser[];
  folders?: Folder[];
  /** The Bot, with its seed and saved finish (null: none chosen) where the server sends them. */
  signIns?: {
    bot: {
      id: string;
      name: string;
      avatarSeed?: string;
      finish?: string | null;
    };
    sites: SignIn[];
  };
  keyCheck?: KeyCheck;
  done?: Done;
  screen?: { label: string; path: string };
};

/** Each act, as its screen's own button names it, and where it lives. */
const ACT: Record<
  string,
  {
    title: (label: string | undefined) => string;
    icon: Icon;
    done: string;
    running?: string;
    refused?: string;
  }
> = {
  disconnect_app: {
    title: (label) =>
      label ? `Disconnect ${label}` : "Disconnect a connector",
    icon: IconPlug,
    done: "Disconnected",
  },
  disconnect_account: {
    title: (label) =>
      label ? `Disconnect ${afterApp(label)}` : "Disconnect an account",
    icon: IconPlug,
    done: "Disconnected",
  },
  default_account: {
    title: () => "Change which account Bots use",
    icon: IconPlug,
    done: "Changed",
  },
  remove_ai: {
    title: (label) => (label ? `Remove ${label}` : "Remove your own AI"),
    icon: IconBrain,
    done: "Removed",
  },
  default_ai: {
    title: () => "Change your default AI",
    icon: IconBrain,
    done: "Changed",
  },
  revoke_api_key: {
    title: () => "Revoke an API key",
    icon: IconKey,
    done: "Revoked",
  },
  revoke_vault_key: {
    title: () => "Remove a key from your Vault",
    icon: IconLock,
    done: "Revoked",
  },
  delete_saved_login: {
    title: () => "Delete a saved login",
    icon: IconLock,
    done: "Deleted",
  },
  disconnect_browser: {
    title: (label) => (label ? `Disconnect ${label}` : "Disconnect a browser"),
    icon: IconBrowser,
    done: "Disconnected",
  },
  revoke_folder: {
    title: () => "Take a folder back",
    icon: IconFolder,
    done: "Revoked",
  },
  stop_folders: {
    title: () => "Stop folder access",
    icon: IconFolder,
    done: "Stopped",
  },
  reset_bot_browser: {
    title: (label) =>
      label ? `Reset ${label}'s browser` : "Reset a Bot's browser",
    icon: IconDeviceDesktop,
    done: "Reset",
  },
  clear_my_browser: {
    title: () => "Clear your OpenBot browser",
    icon: IconBrowser,
    done: "Cleared",
  },
  // As the Bot's Computer page's button names it: "Sign out of github.com".
  sign_out_of_site: {
    title: (label) => (label ? `Sign out of ${label}` : "Sign out of a site"),
    icon: IconWorld,
    done: "Signed out",
  },
  // The app page's Re-check: it changes nothing at the app, so the badge says what it did.
  check_key: {
    title: (label) =>
      label ? `Check your ${label} key` : "Check a connector's key",
    icon: IconKey,
    done: "Checked",
    running: "Checking",
    refused: "Not checked",
  },
};

/** "Gmail: dana@work.example" names the account; the card is about the account. */
function afterApp(label: string): string {
  const at = label.indexOf(": ");
  return at >= 0 ? label.slice(at + 2) : label;
}

const day = dateTimeFormat({ dateStyle: "medium" });

/** A date the server sent, as the screens write one, or nothing when it isn't one. */
function onDay(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const at = new Date(iso);
  return Number.isNaN(at.getTime()) ? null : day.format(at);
}

/** An app's mark on its tile: its logo where the app has one bundled, its initial otherwise. */
function AppMark({ id, name }: { id: string; name: string }) {
  const logo = appVendorLogo(id);
  return logo ? (
    <PluginLogo logo={logo} name={name} />
  ) : (
    <AppInitial name={name} />
  );
}

/**
 * A key's row under its name, in API keys' own words: when it was made, its last use, and its end
 * if it has one. Never any characters of the key: the server sends none.
 *
 * Written here rather than imported from the API keys screen, and the AI rows draw AI providers'
 * glyph on its tile rather than the provider's mark: the chat cards are bundled with every
 * conversation, and the screens' modules bring the brand marks in, which only the app's own build
 * can load (lib/marks.ts reads them with Vite's `import.meta.glob`).
 */
function keyLine(key: ApiKey, now = Date.now()): string {
  const parts = [
    ...(onDay(key.createdAt) ? [`Created ${onDay(key.createdAt)}`] : []),
    key.lastUsedAt ? `Last used ${relativeTime(key.lastUsedAt)}` : "Never used",
  ];
  const ends = key.expiresAt ? new Date(key.expiresAt) : null;
  if (ends && !Number.isNaN(ends.getTime()))
    parts.push(
      `${ends.getTime() <= now ? "Expired" : "Expires"} ${day.format(ends)}`,
    );
  return parts.join(" · ");
}

/**
 * Connect, on an app added for the person that they haven't connected: the press its Apps tile makes,
 * which opens the app's page with the sign-in started (or the key form, for an app that takes a key).
 * It says it is working until that page can draw.
 */
function ConnectOne({
  app,
  appPage,
}: {
  app: { id: string; name: string };
  appPage: ReturnType<typeof useOpenAppPage>;
}) {
  const opening = appPage.opening === app.id;
  return (
    <Button
      aria-label={opening ? undefined : `Connect ${app.name}`}
      disabled={appPage.opening !== null}
      onClick={() => void appPage.open(app.id, true)}
      size="sm"
      variant="outline"
    >
      {opening ? "Connecting…" : "Connect"}
    </Button>
  );
}

function ConnectionsList({
  output,
  state,
  reason,
}: {
  output: ConnectionsOutput;
  state: SettingsToolCardProps["state"];
  reason?: string;
}) {
  const accounts = output.accounts;
  const appPage = useOpenAppPage();
  const includesOtherConnections =
    output.ai ||
    output.apiKeys ||
    output.vaultKeys ||
    output.savedLogins ||
    output.browsers ||
    output.folders;
  const link: SettingsScreenLink | undefined = output.screen
    ? { to: output.screen.path, label: openScreen(output.screen.label) }
    : undefined;
  return (
    <SettingsReadCard
      caption={output.summary ?? "What you've connected to OpenBot."}
      icon={IconPlug}
      state={state}
      title={
        accounts
          ? `Your ${accounts.app.name} accounts`
          : output.apps && !includesOtherConnections
            ? "Your connectors"
            : "Your connections"
      }
      {...(link ? { link } : {})}
      {...(reason ? { reason } : {})}
    >
      {accounts ? (
        <OwnSection empty="No accounts connected." title="Your accounts">
          {accounts.accounts.map((account) => (
            <OwnRow
              description={
                account.isDefault
                  ? "Default. Bots use this account unless you ask for another."
                  : "Bots use it when you ask for it."
              }
              id={account.id}
              key={account.id}
              media={<AppMark id={accounts.app.id} name={accounts.app.name} />}
              title={account.label}
            />
          ))}
        </OwnSection>
      ) : null}
      {output.apps && !accounts ? (
        <OwnSection
          empty="You haven’t connected any accounts yet."
          title="Connectors"
        >
          {[
            ...output.apps.map((app) => (
              <OwnRow
                description={
                  app.needsReconnect ? (
                    <span className="text-warning">
                      Reconnect {app.name} on {CONNECTORS_PAGE}.
                    </span>
                  ) : onDay(app.connectedAt) ? (
                    `Connected ${onDay(app.connectedAt)}`
                  ) : (
                    "Connected"
                  )
                }
                id={app.id}
                key={app.id}
                media={<AppMark id={app.id} name={app.name} />}
                title={app.name}
              />
            )),
            /*
             * The apps added for the person that they haven't connected, as Apps lists them under
             * Your apps: Not connected, and Connect, the tile's one press (its page, signing in).
             */
            ...(output.toConnect ?? []).map((app) => (
              <OwnRow
                description="Not connected"
                id={app.id}
                key={app.id}
                media={<AppMark id={app.id} name={app.name} />}
                tag={<ConnectOne app={app} appPage={appPage} />}
                title={app.name}
              />
            )),
          ]}
        </OwnSection>
      ) : null}
      {output.ai ? (
        <OwnSection empty="No AI of your own yet." title="Your AI">
          {output.ai.map((ai) => (
            <OwnRow
              description={
                ai.ready === false ? (
                  <span className="text-destructive">
                    Can't run right now. Fix it on AI providers.
                  </span>
                ) : (
                  (ai.model ?? undefined)
                )
              }
              id={ai.id}
              key={ai.id}
              tag={
                ai.isDefault && (output.ai?.length ?? 0) > 1 ? (
                  <span className="text-muted-foreground text-xs">Default</span>
                ) : undefined
              }
              media={<IconBrain />}
              title={ai.provider}
            />
          ))}
        </OwnSection>
      ) : null}
      {output.apiKeys ? (
        <OwnSection empty="No API keys yet." title="API keys">
          {output.apiKeys.map((key) => (
            <OwnRow
              description={keyLine(key)}
              id={key.id}
              key={key.id}
              media={<IconKey />}
              title={key.name?.trim() || "Unnamed key"}
            />
          ))}
        </OwnSection>
      ) : null}
      {output.vaultKeys ? (
        <OwnSection empty="No keys yet." title="Keys in your Vault">
          {output.vaultKeys.map((key) => (
            <OwnRow
              description={
                key.runsBots
                  ? `${key.name} · Your Bots run on it. Remove it yourself on Vault.`
                  : key.name
              }
              id={key.id}
              key={key.id}
              media={<IconLock />}
              title={key.provider}
            />
          ))}
        </OwnSection>
      ) : null}
      {output.savedLogins ? (
        <OwnSection empty="No saved logins yet." title="Saved logins">
          {output.savedLogins.map((login) => (
            <OwnRow
              description={[
                login.username,
                login.lastUsedAt
                  ? `last used ${onDay(login.lastUsedAt)}`
                  : "never used",
              ]
                .filter(Boolean)
                .join(" · ")}
              id={login.id}
              key={login.id}
              media={<IconLock />}
              title={login.site}
            />
          ))}
        </OwnSection>
      ) : null}
      {output.browsers ? (
        <OwnSection
          empty="No browsers connected yet."
          title="Connected browsers"
        >
          {output.browsers.map((browser) => (
            <OwnRow
              description={browserLine(browser)}
              id={browser.id}
              key={browser.id}
              media={<IconBrowser />}
              title={browser.label}
            />
          ))}
        </OwnSection>
      ) : null}
      {output.folders ? (
        <OwnSection
          empty="No Bot reads a folder on this computer."
          title="Folders on this computer"
        >
          {output.folders.map((folder) => (
            <OwnRow
              description={<FolderBot folder={folder} />}
              id={folder.id}
              key={folder.id}
              media={<IconFolder />}
              title={folder.folder}
            />
          ))}
        </OwnSection>
      ) : null}
    </SettingsReadCard>
  );
}

/** The Bot that reads a folder, its orb beside its name, and that it only reads. */
function FolderBot({ folder }: { folder: Folder }) {
  const bot = namedBotOf(folder);
  if (!bot) return `${folder.botName} · Read-only`;
  return (
    <span className="inline-flex items-center gap-1">
      <CardBotOrb bot={bot} size={14} />
      {`${folder.botName} · Read-only`}
    </span>
  );
}

/** A site's host, as the Bot's Computer page names it: `admin.example.com`. */
function hostOf(site: string): string {
  try {
    return new URL(site).host || site;
  } catch {
    return site;
  }
}

/**
 * The day a site was signed in to, as the Bot's Computer page writes it: "Dec 8", with the year when
 * it isn't this year. Null for a date that doesn't parse, so the row leaves it out.
 */
function signedInDay(iso: string | undefined, now = new Date()): string | null {
  if (!iso) return null;
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return null;
  return formatDate(when, {
    month: "short",
    day: "numeric",
    ...(when.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

/**
 * `list_sign_ins`: the Bot's Computer page's Signed in list in the conversation, row for row: the
 * site's host and the day, under the section's own name, and the page one press away.
 */
function SignInsList({
  output,
  state,
  reason,
}: {
  output: ConnectionsOutput;
  state: SettingsToolCardProps["state"];
  reason?: string;
}) {
  const signIns = output.signIns;
  const name = signIns?.bot.name;
  const link: SettingsScreenLink | undefined = output.screen
    ? { to: output.screen.path, label: openScreen(output.screen.label) }
    : undefined;
  return (
    <SettingsReadCard
      bot={cardBotOf(signIns?.bot) ?? null}
      caption={output.summary ?? "The sites a Bot stays signed in to."}
      icon={IconWorld}
      state={state}
      title={name ? `Where ${name} is signed in` : "Where a Bot is signed in"}
      {...(link ? { link } : {})}
      {...(reason ? { reason } : {})}
    >
      {signIns ? (
        <OwnSection
          empty={`No sites yet. When you sign ${name ?? "this Bot"} in to a site, it shows here.`}
          title="Signed in"
        >
          {signIns.sites.map((signIn) => {
            const day = signedInDay(signIn.signedInAt);
            return (
              <OwnRow
                description={day ? `Signed in ${day}` : undefined}
                id={signIn.site}
                key={signIn.site}
                media={<IconWorld />}
                title={signIn.host ?? hostOf(signIn.site)}
              />
            );
          })}
        </OwnSection>
      ) : null}
    </SettingsReadCard>
  );
}

/** A browser's last use, as Computer's Connected browsers says it. */
function browserUse(browser: Browser): string {
  if (browser.recording) return "recording now";
  return browser.lastUsedAt
    ? `last used ${relativeTime(browser.lastUsedAt)}`
    : "never used";
}

const capitalised = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

/** When a browser connected, to the minute, as Connected browsers says it. */
const connectedOn = dateTimeFormat({
  dateStyle: "medium",
  timeStyle: "short",
});

/**
 * A browser's row under its name, in Computer's Connected browsers' words: "Connected Nov 12, 2026,
 * 1:00 AM from OpenBot, last used 2 days ago". From an older server that sends no `connectedAt`, its
 * use alone.
 */
function browserLine(browser: Browser): string {
  const at = browser.connectedAt ? new Date(browser.connectedAt) : null;
  const own = browser.via === "openbot-browser";
  if (!at || Number.isNaN(at.getTime()))
    return own
      ? `Your OpenBot browser, ${browserUse(browser)}`
      : capitalised(browserUse(browser));
  const from =
    browser.via === "desktop"
      ? " from OpenBot Desktop"
      : browser.via === "web"
        ? " from OpenBot"
        : "";
  return `${own ? "Your OpenBot browser, connected " : "Connected "}${connectedOn.format(at)}${from}, ${browserUse(browser)}`;
}

/**
 * What a key check found, as the app's page says it beside Re-check: the app's mark, whether the key
 * answered, and when it last passed. The check is never shown as more than it was: one read-only
 * call, named, or nothing called at all for an app that offers no such call.
 */
function KeyVerdict({ check }: { check: KeyCheck }) {
  const { app } = check;
  const passed = check.verified && check.checkedWith !== null;
  const line = passed
    ? `Your key works. ${app.name} answered one read-only call just now.`
    : check.checkedWith === null
      ? `Nothing was called: ${app.name} offers no read-only call to check a key with.`
      : `Your key didn't pass the check. Reconnect ${app.name} with a new key on ${CONNECTORS_PAGE}.`;
  const last = onDay(check.verifiedAt);
  // The app's row as its own list draws it (`OwnRow`): its mark on a tile, then what the check found.
  return (
    <Item
      className="items-start gap-3 px-3 py-2.5"
      data-key-check={passed ? "passed" : "not-passed"}
      size="sm"
      variant="outline"
    >
      <ItemMedia variant="icon">
        <AppMark id={app.id} name={app.name} />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="w-auto gap-1.5 [overflow-wrap:anywhere]">
          {passed ? (
            <IconCircleCheck
              aria-hidden
              className="size-4 shrink-0 text-success"
            />
          ) : (
            <IconAlertTriangle
              aria-hidden
              className="size-4 shrink-0 text-warning"
            />
          )}
          {app.name}
        </ItemTitle>
        <ItemDescription className="line-clamp-none">{line}</ItemDescription>
        {last ? (
          <p className="text-muted-foreground text-xs">Last checked {last}</p>
        ) : null}
      </ItemContent>
    </Item>
  );
}

export function ManageMyConnectionsCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const read = (output ?? {}) as ConnectionsOutput;
  const action =
    read.action ?? (typeof args.action === "string" ? args.action : "list");
  if (action === "list")
    return (
      <ConnectionsList
        output={read}
        state={state}
        {...(reason ? { reason } : {})}
      />
    );
  if (action === "list_sign_ins")
    return (
      <SignInsList
        output={read}
        state={state}
        {...(reason ? { reason } : {})}
      />
    );
  const act = ACT[action] ?? {
    title: () => "Change what you've connected",
    icon: IconPlug,
    done: "Changed",
  };
  const change = settingsChangeOf(output);
  const label = read.done?.label;
  const cardState: SettingsChangeState = state;
  return (
    <SettingsChangeCard
      change={change}
      icon={act.icon}
      state={cardState}
      stateLabels={{
        done: act.done,
        ...(act.running ? { running: act.running } : {}),
        ...(act.refused ? { refused: act.refused } : {}),
      }}
      title={act.title(label)}
      {...(reason ? { reason } : {})}
      {...(state === "done" && read.screen
        ? {
            link: {
              to: read.screen.path,
              label: openScreen(read.screen.label),
            },
          }
        : {})}
    >
      {state === "done" && read.keyCheck ? (
        <KeyVerdict check={read.keyCheck} />
      ) : state === "done" && read.done?.detail && !change?.summary ? (
        <p className="text-muted-foreground text-sm">{read.done.detail}</p>
      ) : null}
    </SettingsChangeCard>
  );
}
