import { formatTime } from "@openbot/shared/time-text";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { dayOf, hostOf } from "@/components/bot-profile/browser-sign-ins";
import { useOpenFilesPanel } from "@/components/channels/files-side-panel";
import { useOpenComputerPanel } from "@/components/computer/redesign-computer";
import {
  IconClock,
  IconDeviceDesktop,
  IconFolder,
  IconKey,
  IconPlayerPause,
  IconPlayerPlay,
  IconWorld,
} from "@/components/icons";
import {
  copyLabel,
  RestoreStatus,
  useSettledRestore,
} from "@/components/manage/workspace-snapshots-section";
import { toast } from "@/components/ui/toast";
import type { AgentProfile } from "@/lib/agents/queries";
import { signOutOfBotBrowserSiteMutationOptions } from "@/lib/bot-browser/mutations";
import { botBrowserSignInsQueryOptions } from "@/lib/bot-browser/queries";
import {
  pauseComputerMutationOptions,
  restoreComputerMutationOptions,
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
  useOffersConversationFiles,
} from "@/lib/deployment/queries";
import { failureSaid } from "@/lib/load-failure";
import { deleteSavedLoginMutationOptions } from "@/lib/passwords/mutations";
import {
  botSavedLoginsQueryOptions,
  type SavedLogin,
  signInSite,
} from "@/lib/passwords/queries";
import { queryClient } from "@/query-client";
import { Confirm } from "./computer-settings-confirm";
import {
  AdminComputers,
  ComputerRetention,
  DesktopFolders,
  WindowsComputer,
} from "./computer-settings-more";
import { ButtonRow } from "./rows";

/*
 * COMPUTER SETTINGS, the new design's page of Bot settings for the Bot's computer (Bot settings >
 * Computer, Setup > Computer, and the computer panel's own settings button): Open computer with how it
 * stands, Pause computer (and Resume computer while paused) where the server says the person may,
 * who shares it, the sites its browser is signed in to with Sign out, the logins saved for them with
 * Forget, its saved copies with Restore, and the conversation's Files and links (in the side panel).
 * Then what today's Computer page has beyond the design's frame, in the design's rows
 * (computer-settings-more.tsx): the notice that an unused computer will lose its files, its folders on
 * this computer, its Windows computer, and for an admin its computers in Admin.
 *
 * Every read and write is the one today's pages make (the computer's status, its browser's sign-ins
 * and their sign-out, its saved copies and their restore, and the Vault's delete of a saved login),
 * or the server's own for pausing, so there is one copy of each. What it asks before it changes something is asked in the page,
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
  // Paused by the person (`pauseComputer`), which the server says; off on its own, it is asleep.
  if (status.paused === true) return "Paused";
  if (status.state === "absent") return "Asleep";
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

/**
 * What the page is asking about before it changes anything: a site to sign out of, a copy to
 * restore, or a saved login to forget.
 */
type Asking =
  | { kind: "signout"; site: string }
  | { kind: "restore"; snapshot: ComputerSnapshot }
  | { kind: "forget"; login: SavedLogin }
  | null;

export function ComputerSettingsPage({
  bot,
  chatId,
}: {
  bot: AgentProfile;
  chatId: string | null;
}) {
  const openComputer = useOpenComputerPanel();
  const openFiles = useOpenFilesPanel();
  const filesOffered = useOffersConversationFiles();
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
  const pause = useMutation(pauseComputerMutationOptions(queryClient, true));
  const resume = useMutation(pauseComputerMutationOptions(queryClient, false));
  const logins = useQuery({
    ...botSavedLoginsQueryOptions(bot.id),
    enabled: computers,
  });
  const forget = useMutation(deleteSavedLoginMutationOptions(queryClient));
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
  const paused = status.data?.paused === true;
  // Pause shows only where the server says this person may pause it, and only while nothing uses it.
  const pausable = status.data?.pausable === true && !paused && !busy;
  const restoring = copies.data?.restore?.state === "running";
  const ask = (next: Exclude<Asking, null>) => {
    // Forgetting a login changes the person's Vault, not the computer, so a task on it needn't end.
    if (busy && next.kind !== "forget") {
      toast.add({ title: BUSY_WORDS });
      return;
    }
    signOut.reset();
    restore.reset();
    forget.reset();
    setAsking(next);
  };
  const pauseOrResume = paused ? resume : pause;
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
      {computers && (paused || pausable) ? (
        <ButtonRow
          chevron={false}
          disabled={pauseOrResume.isPending}
          icon={paused ? IconPlayerPlay : IconPlayerPause}
          onClick={() => {
            pause.reset();
            resume.reset();
            pauseOrResume.mutate(bot.id, {
              onSuccess: () =>
                toast.add({
                  title: paused ? "Computer resumed" : "Computer paused",
                  type: "success",
                }),
            });
          }}
          sub={
            paused
              ? `${bot.name} does nothing on it for you until you resume it.`
              : "Its browser closes until you resume it."
          }
          title={paused ? "Resume computer" : "Pause computer"}
        />
      ) : null}
      {/* The server's own sentence: others share the computer, or it is in use. */}
      {pause.error || resume.error ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(pause.error ?? resume.error)}
        </p>
      ) : null}
      {status.data?.state === "failed" && status.data.reason ? (
        <p className="bot-settings-hint">{status.data.reason}</p>
      ) : null}
      {/* Under how it stands: losing its files is the most urgent thing the page can say. */}
      <ComputerRetention botId={bot.id} computers={computers} />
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
          <p className="bot-settings-hint">
            Signing out of a site doesn't sign the Bot out of Google or another
            account the site signed you in with.
          </p>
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

      {/* The logins saved to the person's Vault for the sites this Bot signed in to: never a password. */}
      {logins.data && logins.data.logins.length > 0 ? (
        <>
          <h3 className="bot-settings-subhead">Saved logins</h3>
          {logins.data.logins.map((login) => {
            const site = signInSite(login.origin);
            return asking?.kind === "forget" && asking.login.id === login.id ? (
              <Confirm
                action="Forget"
                bot={bot}
                error={forget.error}
                key={login.id}
                onCancel={() => setAsking(null)}
                onConfirm={() =>
                  forget.mutate(login.id, {
                    onSuccess: () => {
                      setAsking(null);
                      toast.add({
                        title: `Forgot your login for ${site}`,
                        type: "success",
                      });
                    },
                  })
                }
                pending={forget.isPending}
                title={`Forget your login for ${site}?`}
              >
                It comes out of your Vault. {bot.name}'s browser stays signed
                in, and the next time it needs to sign in there, it asks you.
              </Confirm>
            ) : (
              <ButtonRow
                chevron={false}
                disabled={forget.isPending}
                icon={IconKey}
                key={login.id}
                onClick={() => ask({ kind: "forget", login })}
                sub={login.username}
                title={site}
                value="Forget"
              />
            );
          })}
        </>
      ) : null}

      {copies.data?.available ? (
        <>
          <h3 className="bot-settings-subhead">Saved copies</h3>
          <p className="bot-settings-hint">
            OpenBot saves this computer's files and browser sign-ins once a day
            and keeps the last 7. Restoring a copy puts the computer back the
            way it was then.
          </p>
          {shownCopies.length === 0 ? (
            <p className="bot-settings-copy">
              No saved copies yet. OpenBot saves the first one within a day.
            </p>
          ) : null}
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
                {/* Today's words (workspace-snapshots-section.tsx): the whole computer, for every Bot on it. */}
                Every file and browser sign-in on this computer goes back to how
                it was then, for every Bot that runs on it. Anything that
                changed since is replaced. OpenBot first saves the computer as
                it is now, listed as “Before restore”, so you can undo this. The
                computer restarts, and routines wait until it's back.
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

      <DesktopFolders bot={bot} />
      <WindowsComputer bot={bot} />
      <AdminComputers botId={bot.id} computers={computers} />

      {chatId && filesOffered ? (
        <div className="bot-settings-group">
          <ButtonRow
            icon={IconFolder}
            onClick={() => openFiles({ chat: chatId, bot: bot.id })}
            title="Files and links"
          />
        </div>
      ) : null}
    </div>
  );
}
