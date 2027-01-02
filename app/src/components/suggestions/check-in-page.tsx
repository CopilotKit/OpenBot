import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, type LinkProps, useNavigate } from "@tanstack/react-router";
import { useId, useState } from "react";
import { useProactivityInPanel } from "@/components/bot-proactivity/in-panel";
import { useBotLooking } from "@/components/bot-proactivity/use-bot-looking";
import { IconRadar } from "@/components/icons";
import {
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { WorkRow } from "@/components/licence/work-button";
import { sayLookAnswer } from "@/components/proactivity/look-answer";
import { DeleteRow } from "@/components/routines/delete-row";
import { routinesOf } from "@/components/routines/new-routine-page";
import {
  RoutineDetailMissing,
  useDeletedHere,
} from "@/components/routines/routine-detail-missing";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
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
import { agentListQueryOptions, agentQueryOptions } from "@/lib/agents/queries";
import { PAUSED_LABEL, stoppedLabel } from "@/lib/bot-proactivity/looking";
import { useListedBot } from "@/lib/chief-of-staff/coordinator";
import { useCoordinatorWords } from "@/lib/inbox/design-words";
import { stopIfReadOnly, useReadOnly } from "@/lib/licence/read-only";
import { OFF_WHILE_READ_ONLY } from "@/lib/licence/read-only-words";
import { failureSaid } from "@/lib/load-failure";
import { stopIfNeedsCard } from "@/lib/plan/queries";
import {
  changeProactiveSettingMutationKey,
  changeProactiveSettingMutationOptions,
  checkInPause,
  type ProactiveChange,
  type ProactiveSetting,
  proactiveSettingsQueryOptions,
  watchedSubject,
} from "@/lib/proactive";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";
import {
  blockedLabel,
  checkInStatus,
  intervalItems,
  intervals,
  lastCheckInLine,
  lastCheckInState,
  lastCheckInTone,
  PausedWhy,
  type ProactivityOff,
  TurnBackOnButton,
  useProactivityOff,
} from "./proactive-panel";

/**
 * A check-in's page at `/routines/check-ins/$checkInId`: one focus of a Bot, reached from What it
 * watches on the Bot's Proactivity tab, and back there. The address stays, so old links open.
 *
 * Read from the check-ins list rather than a read of its own, so the row and the page are the same
 * record. `agentId` is the Bot it came from, for the back link before the check-in is read.
 */
export function CheckInRoutePage({
  checkInId,
  agentId,
}: {
  checkInId: string;
  agentId?: string;
}) {
  const settings = useQuery(proactiveSettingsQueryOptions());
  const bots = useQuery(agentListQueryOptions());
  const hidden = useQuery(agentListQueryOptions(true));
  const off = useProactivityOff();
  const deleted = useDeletedHere<{
    setting: { id: string };
    change: ProactiveChange;
  }>(
    changeProactiveSettingMutationKey,
    ({ setting, change }) =>
      change.kind === "remove" && setting.id === checkInId,
  );
  const setting = settings.data?.find((row) => row.id === checkInId);
  // Back to its Bot's Proactivity tab, where its focuses are listed; Routines only when no Bot is known.
  const botId = setting?.botId ?? agentId;
  const back: LinkProps = botId
    ? { to: "/bots/$agentId/proactivity", params: { agentId: botId } }
    : routinesOf(undefined);
  const listedBot = [...(bots.data ?? []), ...(hidden.data ?? [])].find(
    (bot) => bot.id === setting?.botId,
  );
  const listed = listedBot?.name;
  // A Bot neither list has is read on its own, so the page still says its real name.
  const alone = useQuery({
    ...agentQueryOptions(setting?.botId ?? ""),
    enabled:
      setting !== undefined &&
      bots.isSuccess &&
      hidden.isSuccess &&
      listed === undefined,
    retry: false,
  });
  const naming = useListedBot();
  if (!setting)
    return (
      <RoutineDetailMissing
        back={back}
        backLabel={botId ? "Proactivity" : "Routines"}
        deleted={deleted}
        icon={IconRadar}
        kind="check-in"
        read={settings}
      />
    );
  // Named by the one rule: the coordinator's Bot is the checks across Bots in the new design.
  const botName = naming.from(
    setting.botId,
    listed ?? alone.data?.name ?? "A Bot",
  );
  // A Bot at an AG-UI address looks with its own agent there.
  const ownAgent = Boolean(listedBot?.endpoint ?? alone.data?.endpoint);
  return (
    <CheckInPage
      back={back}
      off={off}
      botName={botName}
      ownAgent={ownAgent}
      key={setting.id}
      setting={setting}
    />
  );
}

/**
 * Everything about one check-in: whether it is on, running it now, how often it looks, and removing
 * it. Each takes effect at once; Remove, the last row, asks first, then returns to the list.
 */
export function CheckInPage({
  setting,
  botName,
  off,
  back,
  ownAgent = false,
}: {
  setting: ProactiveSetting;
  botName: string;
  /**
   * Whether the Bot runs at an AG-UI address somebody connected: it looks with its own agent there,
   * whose own tools OpenBot can't hold to reads, and the page says so.
   */
  ownAgent?: boolean;
  /** Who turned proactivity off for this person, so no check-in runs for them now, or null. */
  off: ProactivityOff;
  /** Its Bot's Proactivity tab, where its focuses are listed. */
  back: LinkProps;
}) {
  const id = useId();
  const navigate = useNavigate();
  const change = useMutation(
    changeProactiveSettingMutationOptions(queryClient),
  );
  const [confirming, setConfirming] = useState(false);
  // It doesn't look while its Bot doesn't: off for all, paused, or read-only (`useBotLooking`).
  const looking = useBotLooking(setting.botId);
  const readOnly = useReadOnly();
  const words = useCoordinatorWords();
  const blocked = looking ? stoppedLabel(looking) : blockedLabel(off, readOnly);
  /*
   * The admin's choice is theirs: the switch shows off and can't be pressed, as the person's own
   * switch in Notifications does, and the person's choice is kept for when it is back on.
   */
  const locked = off === "admin";
  const last = lastCheckInLine(setting.lastRun);
  /*
   * Run now was queued and nothing has started since: say it is on its way until the check-in it
   * queued shows up as the last one, so the press is never followed by nothing.
   */
  const queuedAt =
    change.isSuccess && change.data?.queued ? change.submittedAt : null;
  const onItsWay =
    !readOnly &&
    queuedAt !== null &&
    !(setting.lastRun && Date.parse(setting.lastRun.startedAt) >= queuedAt);
  const removing =
    change.isPending && change.variables.change.kind === "remove";
  const subject = watchedSubject(setting.subject, botName);
  const status = checkInStatus(setting, blocked);
  // Its Bot's Proactivity paused: said with why, and Turn back on, in place of a next time.
  const paused = status === PAUSED_LABEL;
  // In the new design, a page of the Bot's Proactivity in the side panel, with the panel's Back.
  const inPanel = useProactivityInPanel();
  const title = subject || `${botName}'s proactivity`;

  const body = (
    <>
      {/* What can be done to it now. The page title names it, so this section has no heading. */}
      <PageSection>
        <PageRows>
          <Item data-paused={paused ? "" : undefined} size="sm">
            <ItemContent>
              <ItemTitle>{status}</ItemTitle>
              {paused ? (
                <PausedWhy
                  botId={setting.botId}
                  pause={checkInPause(setting)}
                />
              ) : null}
              {onItsWay ? (
                <ItemDescription>
                  Queued. It looks within a minute.
                </ItemDescription>
              ) : last ? (
                <ItemDescription
                  className={cn(
                    "line-clamp-none",
                    lastCheckInTone(setting.lastRun),
                  )}
                  data-last-check={lastCheckInState(setting.lastRun)}
                >
                  {last}
                </ItemDescription>
              ) : null}
            </ItemContent>
            {paused ? (
              <ItemActions>
                <TurnBackOnButton botId={setting.botId} />
              </ItemActions>
            ) : null}
          </Item>
          {ownAgent ? (
            <>
              <Separator />
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>Looks with its own agent</ItemTitle>
                  <ItemDescription className="line-clamp-none">
                    OpenBot can't stop that agent's own tools from making
                    changes. Anything it raises still needs your approval.
                  </ItemDescription>
                </ItemContent>
              </Item>
            </>
          ) : null}
          <Separator />
          <Item size="sm">
            <ItemContent>
              <ItemTitle>On</ItemTitle>
              <ItemDescription>
                {!setting.enabled
                  ? "Paused. It won't look until you turn it on."
                  : off === "admin"
                    ? "It looks again once your admin turns proactivity back on."
                    : off === "self"
                      ? "It looks again once you turn proactivity back on in your Chief of Staff's settings."
                      : paused
                        ? "Paused. It doesn't look until you turn it back on."
                        : readOnly
                          ? "On, but it doesn't look while OpenBot is read-only."
                          : "It looks on its own, and tells you when something needs you."}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              {/* Binary and immediate: it takes effect when switched, there is no save. */}
              <Switch
                aria-label="Proactivity on"
                checked={setting.enabled && !locked}
                disabled={change.isPending || locked}
                onCheckedChange={(next) => {
                  // Turning it off is always open; on, it would start work that can't run.
                  if (next && stopIfReadOnly()) return;
                  if (next !== setting.enabled)
                    change.mutate({ setting, change: { kind: "toggle" } });
                }}
              />
            </ItemActions>
          </Item>
          <Separator />
          <Item
            render={
              <WorkRow
                disabled={
                  !setting.enabled ||
                  // Read-only is no reason of the check's own: the row looks off, and a press says why.
                  (!!blocked && blocked !== OFF_WHILE_READ_ONLY) ||
                  change.isPending
                }
                onClick={() => {
                  // Bots can't run until a card is added: the dialog says why, in place of a run.
                  if (stopIfNeedsCard()) return;
                  // What it answered is a toast, as every Look now's is: a look under way opens.
                  change.mutate(
                    { setting, change: { kind: "run" } },
                    {
                      onSuccess: (answer) => {
                        if (answer)
                          sayLookAnswer(answer, () => {
                            if (answer.look)
                              void navigate({
                                to: "/channel/$channelId",
                                params: {
                                  channelId: answer.look.conversationId,
                                },
                              });
                          });
                      },
                    },
                  );
                }}
                type="button"
              />
            }
            size="sm"
          >
            <ItemContent>
              <ItemTitle>
                {change.isPending && change.variables.change.kind === "run"
                  ? "Starting…"
                  : "Run now"}
              </ItemTitle>
              <ItemDescription>
                {!setting.enabled
                  ? "It's paused. Turn it on first."
                  : ownAgent
                    ? "Looks now, instead of waiting for the next time."
                    : "Looks now, instead of waiting for the next time. It only reads."}
              </ItemDescription>
            </ItemContent>
          </Item>
          <Separator />
          {setting.followsChiefOfStaff ? (
            /*
             * Its Bot reports to the person's Chief of Staff, so it looks when that runs: its own
             * schedule does nothing while it does, and the one place to change it is a link away.
             */
            <Item data-follows-chief-of-staff size="sm">
              <ItemContent>
                <ItemTitle>How often</ItemTitle>
                <ItemDescription>{words.onSchedule}</ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button
                  render={(props) => (
                    <Link to="/chief-of-staff/settings/schedule" {...props} />
                  )}
                  size="sm"
                  variant="outline"
                >
                  Change
                </Button>
              </ItemActions>
            </Item>
          ) : (
            <Item size="sm">
              <ItemContent>
                <ItemTitle>
                  <label htmlFor={`${id}-interval`}>How often</label>
                </ItemTitle>
              </ItemContent>
              <ItemActions>
                {/* Writes on pick: one value, no draft worth holding. */}
                <Select
                  disabled={change.isPending}
                  items={intervalItems}
                  onValueChange={(minutes) => {
                    if (minutes !== null && minutes !== setting.intervalMinutes)
                      change.mutate({
                        setting,
                        change: { kind: "interval", minutes },
                      });
                  }}
                  value={setting.intervalMinutes}
                >
                  <SelectTrigger className="w-44" id={`${id}-interval`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {intervals.map((interval) => (
                      <SelectItem
                        key={interval.minutes}
                        value={interval.minutes}
                      >
                        {interval.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </ItemActions>
            </Item>
          )}
          <Separator />
          <DeleteRow
            description={`${botName} stops looking at this for good.`}
            onClick={() => {
              change.reset();
              setConfirming(true);
            }}
            title="Remove proactive check"
          />
        </PageRows>
        {change.error && !confirming ? (
          <p className="mt-3 text-destructive text-sm" role="alert">
            {failureSaid(change.error)}
          </p>
        ) : null}
      </PageSection>

      <Dialog onOpenChange={setConfirming} open={confirming}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove this proactive check?</DialogTitle>
            <DialogDescription>
              {botName} stops looking at this for good. You can't undo this.
            </DialogDescription>
          </DialogHeader>
          {change.error ? (
            <DialogBody className="mt-4">
              <p className="text-destructive text-sm" role="alert">
                {failureSaid(change.error)}
              </p>
            </DialogBody>
          ) : null}
          <DialogFooter className="mt-4">
            <Button
              onClick={() => setConfirming(false)}
              size="sm"
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              disabled={removing}
              onClick={() =>
                change.mutate(
                  { setting, change: { kind: "remove" } },
                  // Usually the route has gone back already, on the list without it. This is
                  // for a list that couldn't be read again. In the panel, its Back.
                  {
                    onSuccess: () =>
                      inPanel
                        ? inPanel.back()
                        : navigate({ ...back, replace: true }),
                  },
                )
              }
              size="sm"
              type="button"
              variant="destructive"
            >
              {removing ? "Removing…" : "Remove"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );

  // The design's focus page (`focusPage`): what it watches, its Bot, then what it looks for.
  if (inPanel)
    return (
      <div className="plan-page" data-plan-view="proactivity-focus">
        <h2 className="plan-title">{title}</h2>
        <p className="plan-intro">{botName}</p>
        <p className="plan-instruction">
          {setting.focus || "Anything that needs you"}
        </p>
        {body}
      </div>
    );
  return (
    <PageShell
      backButton={{ label: "Proactivity", linkProps: back }}
      description={[subject ? botName : null, setting.focus]
        .filter(Boolean)
        .join(" · ")}
      title={title}
    >
      {body}
    </PageShell>
  );
}
