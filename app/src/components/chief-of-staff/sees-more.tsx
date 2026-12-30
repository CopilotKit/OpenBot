import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Fragment, useEffect, useId } from "react";
import { IconPlug } from "@/components/icons";
import {
  PageEmpty,
  PageRows,
  PageSection,
} from "@/components/layout/page-shell";
import {
  AppInitial,
  appVendorLogo,
  appVendorMark,
  PluginLogo,
} from "@/components/plugins/plugin-logo";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { agentListQueryOptions } from "@/lib/agents/queries";
import {
  type AppChange,
  chooseChiefOfStaffBotMutationOptions,
  firstLookMutationOptions,
  pauseChiefOfStaffMutationOptions,
  updateChiefOfStaffAppsMutationOptions,
} from "@/lib/chief-of-staff/mutations";
import {
  type ChiefOfStaffAnswer,
  chiefOfStaffAppsQueryOptions,
  type ReadApp,
} from "@/lib/chief-of-staff/queries";
import { useReadOnly } from "@/lib/licence/read-only";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { queryClient } from "@/query-client";

/**
 * What the Chief of Staff's page shows of what it sees beyond its Bots, on a server that has it: the
 * apps it reads (each switchable), which Bot does the job, and a switch to pause it. Every row writes
 * as soon as it changes, as the page's other rows do. A server from before these sends none of
 * `apps`, `builtIn` or `paused`, and the page draws none of these rows.
 */

type Configured = NonNullable<ChiefOfStaffAnswer["chiefOfStaff"]>;

/** Chief of Staff ids whose first look this page load has already started. */
const firstLooksStarted = new Set<string>();

/**
 * A Chief of Staff that has never looked (a read made it, and nobody has opened it yet) runs its
 * first look as the page opens, live in its conversation, as Set up did. Once per Chief of Staff per
 * page load: leaving and coming back while that look runs starts no second one. Not while
 * proactivity is off for the person or they paused it, and not while OpenBot is read-only for want of a
 * payment: it runs once somebody has paid.
 */
export function useFirstLook(
  chiefOfStaff: Configured | null,
  off: string | null,
) {
  const firstLook = useMutation(firstLookMutationOptions(queryClient));
  const readOnly = useReadOnly();
  const due =
    !readOnly &&
    chiefOfStaff !== null &&
    chiefOfStaff.hasLooked === false &&
    off === null &&
    !chiefOfStaff.paused;
  const botId = chiefOfStaff?.botId ?? "";
  const { mutate } = firstLook;
  useEffect(() => {
    if (!due || firstLooksStarted.has(botId)) return;
    firstLooksStarted.add(botId);
    mutate();
  }, [due, botId, mutate]);
  return firstLook;
}

/** Forget which first looks were started, for a test that opens the page afresh. */
export function forgetFirstLooks() {
  firstLooksStarted.clear();
}

/** The Pause row's label: on, it doesn't look until it is switched off again. */
export const PAUSE_LABEL = "Pause";

/**
 * Pause the Chief of Staff, or start it again: one switch, saved as soon as it changes. Paused, it
 * keeps everything it is set to, and the Bots that report to it look on their own schedules.
 */
export function PauseRow({
  chiefOfStaff,
  off,
}: {
  chiefOfStaff: Configured;
  off: string | null;
}) {
  const pause = useMutation(pauseChiefOfStaffMutationOptions(queryClient));
  const readOnly = useReadOnly();
  const paused = pause.isPending
    ? pause.variables
    : chiefOfStaff.paused === true;
  return (
    <>
      {/* Found by a data attribute of its own: a data-slot would replace the row's, and the
          list would no longer line its words up with the others'. */}
      <Item data-pause-row size="sm">
        <ItemContent>
          <ItemTitle>{PAUSE_LABEL}</ItemTitle>
          <ItemDescription>
            {paused
              ? "It doesn't look until you switch this off. Your Bots look on their own schedules."
              : readOnly
                ? "It doesn't look while OpenBot is read-only."
                : "It looks on its schedule. Pause it to stop for a while."}
          </ItemDescription>
          {pause.error ? (
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(pause.error)}
            </p>
          ) : null}
        </ItemContent>
        <ItemActions>
          <Switch
            aria-label="Pause your Chief of Staff"
            checked={paused}
            disabled={off === "admin" || pause.isPending}
            onCheckedChange={(next) => pause.mutate(next)}
          />
        </ItemActions>
      </Item>
      <Separator />
    </>
  );
}

/** The Bot chooser's label, and its first choice: the Bot OpenBot makes for the role. */
export const WHICH_BOT_LABEL = "Which Bot is your Chief of Staff";
export const OPENBOT_OWN = "OpenBot's own";
const BUILT_IN = "openbot";

/**
 * Which Bot is the Chief of Staff: the one OpenBot makes for the role, or one of the person's own
 * Bots, a Bot they connected included. Only their own: the role's grants are written on the Bot.
 * Its schedule, Bots, apps and instructions carry over to the one chosen.
 */
export function ChooseBotSection({
  chiefOfStaff,
  off,
}: {
  chiefOfStaff: Configured;
  off: string | null;
}) {
  return (
    <PageSection
      description="Any of your own Bots can do the job, including one you connected."
      title="Its Bot"
    >
      <PageRows>
        <ChooseBotRow chiefOfStaff={chiefOfStaff} off={off} />
      </PageRows>
    </PageSection>
  );
}

/**
 * Whether a Bot is the one OpenBot made for the role: listed once, as "OpenBot's own", never again by
 * its name among the person's Bots. The server names it whether it holds the role or is kept while
 * another Bot does (`builtInBotId`); a server from before that names it only while it holds the role.
 */
export function isOpenBotsOwn(chiefOfStaff: Configured, botId: string) {
  if (chiefOfStaff.builtInBotId) return botId === chiefOfStaff.builtInBotId;
  return chiefOfStaff.builtIn !== false && botId === chiefOfStaff.botId;
}

/**
 * The Bot chooser as one row, for a section that holds other rows too (the settings screen's How it
 * works). Its failure is said in the row, under its description.
 */
export function ChooseBotRow({
  chiefOfStaff,
  off,
}: {
  chiefOfStaff: Configured;
  off: string | null;
}) {
  const id = useId();
  const bots = useQuery(agentListQueryOptions());
  const choose = useMutation(chooseChiefOfStaffBotMutationOptions(queryClient));
  const saved = chiefOfStaff.builtIn === false ? chiefOfStaff.botId : BUILT_IN;
  const shown = choose.isPending ? (choose.variables ?? BUILT_IN) : saved;
  const own = (bots.data ?? []).filter(
    (bot) =>
      bot.mine && !bot.systemOwned && !isOpenBotsOwn(chiefOfStaff, bot.id),
  );
  const items = [
    { value: BUILT_IN, label: OPENBOT_OWN },
    ...own.map((bot) => ({ value: bot.id, label: bot.name })),
    // The Bot doing it now, even if the list doesn't hold it (not read yet, or hidden).
    ...(saved !== BUILT_IN && !own.some((bot) => bot.id === saved)
      ? [{ value: saved, label: chiefOfStaff.name || "Your Bot" }]
      : []),
  ];
  return (
    <Item data-choose-bot-row size="sm">
      <ItemContent>
        <ItemTitle>
          <label htmlFor={`${id}-bot`}>{WHICH_BOT_LABEL}</label>
        </ItemTitle>
        <ItemDescription>
          Any of your own Bots, one you connected included. Its schedule, Bots,
          connectors and instructions carry over.
        </ItemDescription>
        {choose.error ? (
          <p className="text-destructive text-sm" role="alert">
            {failureSaid(choose.error)}
          </p>
        ) : null}
      </ItemContent>
      <ItemActions>
        <Select
          disabled={off === "admin" || choose.isPending}
          items={items}
          onValueChange={(value) => {
            if (value === null || value === shown) return;
            choose.mutate(value === BUILT_IN ? null : String(value));
          }}
          value={shown}
        >
          <SelectTrigger className="max-w-44" id={`${id}-bot`} size="sm">
            <SelectValue className="truncate" />
          </SelectTrigger>
          <SelectContent align="end" alignItemWithTrigger={false} sticky>
            {items.map((item) => (
              <SelectItem key={item.value} value={item.value}>
                {item.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </ItemActions>
    </Item>
  );
}

/**
 * An app's mark on its tile: its logo where the app has one bundled, its initial otherwise. The
 * page's rows and the chat card's draw the same one.
 */
export function AppMark({ id, name }: { id: string; name: string }) {
  const mark = appVendorMark(id);
  if (mark) {
    const Mark = mark;
    return <Mark />;
  }
  const logo = appVendorLogo(id);
  return logo ? (
    <PluginLogo logo={logo} name={name} />
  ) : (
    <AppInitial name={name} />
  );
}

/** The apps section's title, and each app's switch's name. */
export const APPS_TITLE = "Connectors it reads";
export const readAppLabel = (name: string) => `Read ${name}`;

/**
 * The apps the person connected, each with a switch for whether the Chief of Staff reads it, saved
 * as soon as it changes. It reads only through an app's actions that read, with the person's own
 * account. A cut-off connection says so, with where to connect it again.
 */
export function AppsSection({ off }: { off: string | null }) {
  const apps = useQuery(chiefOfStaffAppsQueryOptions());
  const update = useMutation(
    updateChiefOfStaffAppsMutationOptions(queryClient),
  );
  const pending: AppChange | undefined = update.isPending
    ? update.variables
    : undefined;
  const list = apps.data ?? [];
  const reads = (app: ReadApp) =>
    pending?.appId === app.appId ? pending.enabled : app.enabled;
  return (
    <PageSection
      count={apps.data ? list.filter(reads).length : undefined}
      description="It only reads them, with your own account."
      learnMore="It has read-only access. Switching a connector off here keeps it available to your other Bots. Newly connected accounts are included by default."
      title={APPS_TITLE}
    >
      {apps.isPending ? null : apps.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            apps.error,
            "Couldn't load your connectors. Try again in a moment.",
          )}
        </p>
      ) : list.length === 0 ? (
        <PageEmpty
          action={
            <Button
              render={(props) => <Link to="/connections" {...props} />}
              size="sm"
              variant="outline"
            >
              Open Connectors
            </Button>
          }
          icon={IconPlug}
          title="No connectors yet"
        >
          Connect an account to let your Chief of Staff read from it.
        </PageEmpty>
      ) : (
        <PageRows>
          {list.map((app, index) => (
            <Fragment key={app.appId}>
              {index > 0 ? <Separator /> : null}
              <Item data-app-id={app.appId} size="sm">
                <ItemMedia variant="icon">
                  <AppMark id={app.appId} name={app.name} />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>
                    <span className="truncate">{app.name}</span>
                    {app.needsReconnect ? (
                      <Badge variant="warning">Needs reconnecting</Badge>
                    ) : null}
                  </ItemTitle>
                  <ItemDescription>
                    {app.needsReconnect ? (
                      <>
                        Reconnect {app.name} in{" "}
                        <Link to="/connections">Connectors in the sidebar</Link>
                        .
                      </>
                    ) : reads(app) ? (
                      "It reads through this connector."
                    ) : (
                      "It doesn't read through this connector."
                    )}
                  </ItemDescription>
                </ItemContent>
                <ItemActions>
                  <Switch
                    aria-label={readAppLabel(app.name)}
                    checked={reads(app)}
                    disabled={off === "admin" || update.isPending}
                    onCheckedChange={(enabled) =>
                      update.mutate({ appId: app.appId, enabled })
                    }
                  />
                </ItemActions>
              </Item>
            </Fragment>
          ))}
        </PageRows>
      )}
      {update.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(update.error)}
        </p>
      ) : null}
    </PageSection>
  );
}
