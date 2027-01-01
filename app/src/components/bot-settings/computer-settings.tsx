import { formatTime } from "@openbot/shared/time-text";
import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { dayOf, hostOf } from "@/components/bot-profile/browser-sign-ins";
import { useOpenComputerPanel } from "@/components/computer/redesign-computer";
import {
  IconClock,
  IconDeviceDesktop,
  IconFolder,
  IconMoon,
  IconWorld,
} from "@/components/icons";
import {
  copyLabel,
  RestoreStatus,
  useSettledRestore,
} from "@/components/manage/workspace-snapshots-section";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import type { AgentProfile } from "@/lib/agents/queries";
import { signOutOfBotBrowserSiteMutationOptions } from "@/lib/bot-browser/mutations";
import { botBrowserSignInsQueryOptions } from "@/lib/bot-browser/queries";
import {
  restoreComputerMutationOptions,
  wakeComputerMutationOptions,
} from "@/lib/computers/mutations";
import {
  activityState,
  type ComputerSnapshot,
  type ComputerStatus,
  computerStatusQueryOptions,
  workspaceSnapshotsQueryOptions,
} from "@/lib/computers/queries";
import {
  useNoBotComputers,
  useOffersBotBrowserSignIns,
} from "@/lib/deployment/queries";
import { finishAttributes } from "@/lib/finish";
import { failureSaid } from "@/lib/load-failure";
import { queryClient } from "@/query-client";
import { ButtonRow, LinkRow, useFollow } from "./rows";

/*
 * COMPUTER SETTINGS, the new design's page of Bot settings for the Bot's computer (Bot settings >
 * Computer, Setup > Computer, and the computer panel's own settings button): Open computer with how it
 * stands, Resume computer while it is off, who shares it, the sites its browser is signed in to with
 * Sign out, its saved copies with Restore, and the conversation's Files and links.
 *
 * Every read and write is the one today's Computer page makes (the computer's status, its browser's
 * sign-ins and their sign-out, its saved copies and their restore, and the start opening its screen
 * makes), so there is one copy of each. What it asks before it changes something is asked in the page,
 * as the design asks it, not in a dialog.
 */

/** How often a computer on its way up is read again, until it is up (as the Computer page reads it). */
const STARTING_POLL_MS = 5_000;

/** What the design says to press while the computer is busy with a task or in the person's hands. */
const BUSY_WORDS = "Finish the current task or hand back control first.";

/**
 * How the computer stands, in the design's words under Open computer: off, in the person's hands,
 * waiting for them, in a Bot's use, or ready. A state the design has no word for keeps the Computer
 * page's; one this app doesn't know says nothing.
 */
export function computerStanding(
  status: ComputerStatus | undefined,
): string | undefined {
  if (!status) return undefined;
  if (status.state === "absent") return "Paused";
  const activity = status.activity ? activityState(status.activity) : "idle";
  if (activity === "held") return "You have control";
  if (activity === "waiting") return "Waiting for you";
  if (activity === "working") return "In use";
  switch (status.state) {
    case "ready":
      return "Ready";
    case "starting":
      return "Starting";
    case "unreachable":
      return "Not answering";
    case "failed":
      return "Can't start";
    default:
      return undefined;
  }
}

/** When a site was signed in to: the time on the day it was, else the day. */
function signedInWhen(iso: string, now: Date = new Date()): string | undefined {
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return undefined;
  if (when.toDateString() === now.toDateString())
    return `Signed in at ${formatTime(when, { hour: "numeric", minute: "2-digit" })}`;
  const day = dayOf(iso, now);
  return day ? `Signed in ${day}` : undefined;
}

/** What the page is asking about before it changes anything: a site to sign out of, or a copy to restore. */
type Asking =
  | { kind: "signout"; site: string }
  | { kind: "restore"; snapshot: ComputerSnapshot }
  | null;

export function ComputerSettingsPage({
  bot,
  chatId,
}: {
  bot: AgentProfile;
  chatId: string | null;
}) {
  const follow = useFollow();
  const openComputer = useOpenComputerPanel();
  const noComputers = useNoBotComputers();
  const computers = noComputers === false;
  const status = useQuery({
    ...computerStatusQueryOptions(bot.id),
    enabled: computers,
    retry: false,
    refetchInterval: (query) =>
      query.state.data?.state === "starting" ? STARTING_POLL_MS : false,
  });
  const signInsOffered = useOffersBotBrowserSignIns();
  const sites = useQuery({
    ...botBrowserSignInsQueryOptions(bot.id),
    enabled: signInsOffered,
  });
  const copies = useQuery({
    ...workspaceSnapshotsQueryOptions(bot.id),
    enabled: computers,
  });
  useSettledRestore(bot.id, copies.data?.restore ?? null);
  const wake = useMutation(wakeComputerMutationOptions(queryClient));
  const signOut = useMutation(
    signOutOfBotBrowserSiteMutationOptions(queryClient, bot.id),
  );
  const restore = useMutation(restoreComputerMutationOptions(queryClient));
  const [asking, setAsking] = useState<Asking>(null);

  const activity = status.data?.activity
    ? activityState(status.data.activity)
    : "idle";
  // A Bot's task on it, or the person holding it: Sign out and Restore wait, as the design has them.
  const busy = activity !== "idle";
  const off = status.data?.state === "absent";
  const restoring = copies.data?.restore?.state === "running";
  const ask = (next: Exclude<Asking, null>) => {
    if (busy) {
      toast.add({ title: BUSY_WORDS });
      return;
    }
    signOut.reset();
    restore.reset();
    setAsking(next);
  };
  const shownCopies = copies.data?.available ? copies.data.snapshots : [];

  return (
    <div className="bot-settings" data-page="computer">
      {computers ? (
        <ButtonRow
          icon={IconDeviceDesktop}
          onClick={() =>
            openComputer({ botId: bot.id, name: bot.name, chat: chatId })
          }
          sub={computerStanding(status.data)}
          title="Open computer"
        />
      ) : null}
      {computers && off && !busy ? (
        <ButtonRow
          disabled={wake.isPending}
          icon={IconMoon}
          onClick={() => {
            wake.reset();
            wake.mutate(bot.id);
          }}
          title="Resume computer"
        />
      ) : null}
      {wake.error ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(wake.error)}
        </p>
      ) : null}
      {noComputers === true ? (
        <p className="bot-settings-copy">
          Bots can't browse or run commands on this OpenBot.
        </p>
      ) : (
        <p className="bot-settings-copy">
          {bot.isolated
            ? `People who use ${bot.name} share this computer, including files and sign-ins.`
            : "Files and sign-ins on this computer carry across chats."}
        </p>
      )}

      {signInsOffered ? (
        <>
          <h3 className="bot-settings-subhead">Signed in</h3>
          {sites.isPending ? null : sites.error ? (
            <p className="bot-settings-refused" role="alert">
              {failureSaid(sites.error)}
            </p>
          ) : sites.data.length === 0 ? (
            <p className="bot-settings-copy">No sites signed in.</p>
          ) : (
            sites.data.map((signIn) => {
              const host = hostOf(signIn.site);
              return asking?.kind === "signout" &&
                asking.site === signIn.site ? (
                <Confirm
                  action="Sign out"
                  bot={bot}
                  error={signOut.error}
                  key={signIn.site}
                  onCancel={() => setAsking(null)}
                  onConfirm={() =>
                    signOut.mutate(signIn.site, {
                      onSuccess: () => {
                        setAsking(null);
                        toast.add({
                          title: `Signed out of ${host}`,
                          type: "success",
                        });
                      },
                    })
                  }
                  pending={signOut.isPending}
                  title={`Sign out of ${host}?`}
                >
                  {bot.isolated
                    ? `Everyone using ${host} in this browser will be signed out.`
                    : "Its browser forgets this sign-in. The Bot can't use the site as you until you sign it in again."}
                </Confirm>
              ) : (
                <ButtonRow
                  chevron={false}
                  disabled={signOut.isPending}
                  icon={IconWorld}
                  key={signIn.site}
                  onClick={() => ask({ kind: "signout", site: signIn.site })}
                  sub={signedInWhen(signIn.signedInAt)}
                  title={host}
                  value="Sign out"
                />
              );
            })
          )}
        </>
      ) : null}

      {shownCopies.length > 0 && copies.data ? (
        <>
          <h3 className="bot-settings-subhead">Saved copies</h3>
          {copies.data.restore ? (
            <RestoreStatus
              className="computer-settings-restore"
              restore={copies.data.restore}
              snapshots={copies.data.snapshots}
            />
          ) : null}
          {shownCopies.map((snapshot) =>
            asking?.kind === "restore" && asking.snapshot.id === snapshot.id ? (
              <Confirm
                action="Restore it"
                bot={bot}
                error={restore.error}
                key={snapshot.id}
                onCancel={() => setAsking(null)}
                onConfirm={() =>
                  restore.mutate(
                    { botId: bot.id, snapshotId: snapshot.id },
                    { onSuccess: () => setAsking(null) },
                  )
                }
                pending={restore.isPending}
                title="Restore this copy?"
              >
                The current files and sign-ins will be saved first. The
                conversation stays as it is.
              </Confirm>
            ) : (
              <ButtonRow
                chevron={false}
                disabled={
                  !copies.data?.canRestore || restoring || restore.isPending
                }
                icon={IconClock}
                key={snapshot.id}
                onClick={() => ask({ kind: "restore", snapshot })}
                sub={
                  snapshot.kind === "before-restore"
                    ? "Saved just before a restore."
                    : "Saved automatically."
                }
                title={copyLabel(snapshot)}
                value={copies.data?.canRestore ? "Restore" : undefined}
              />
            ),
          )}
        </>
      ) : null}

      {chatId ? (
        <div className="bot-settings-group">
          <LinkRow
            icon={IconFolder}
            link={{
              to: "/channel/$channelId",
              params: { channelId: chatId },
              search: { files: true },
            }}
            onFollow={follow}
            title="Files and links"
          />
        </div>
      ) : null}
    </div>
  );
}

/**
 * The design's question in the page, in place of the row it is about: what it asks, what happens, then
 * the change (in the Bot's colour) and Cancel. A refusal stays in it with the server's words. It takes
 * focus from the row it replaced, so the question is what is read next.
 */
function Confirm({
  bot,
  title,
  children,
  action,
  pending,
  error,
  onConfirm,
  onCancel,
}: {
  bot: AgentProfile;
  title: string;
  children: ReactNode;
  action: string;
  pending: boolean;
  error: Error | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const box = useRef<HTMLFieldSetElement>(null);
  useEffect(() => {
    box.current?.focus({ preventScroll: true });
  }, []);
  return (
    <fieldset
      className="computer-settings-confirm"
      ref={box}
      tabIndex={-1}
      {...finishAttributes(bot.avatarSeed, bot.finish)}
    >
      {/* Names the question; the same words are drawn as its heading. */}
      <legend className="sr-only">{title}</legend>
      <b aria-hidden>{title}</b>
      <p className="computer-settings-said">{children}</p>
      {error ? (
        <p className="computer-settings-refused" role="alert">
          {failureSaid(error)}
        </p>
      ) : null}
      <div>
        <Button
          className="computer-button"
          data-primary=""
          disabled={pending}
          onClick={onConfirm}
          size="sm"
        >
          {action}
        </Button>
        <Button
          className="computer-button"
          data-quiet=""
          disabled={pending}
          onClick={onCancel}
          size="sm"
          variant="ghost"
        >
          Cancel
        </Button>
      </div>
    </fieldset>
  );
}
