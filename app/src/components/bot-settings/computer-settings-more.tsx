import {
  useInfiniteQuery,
  useMutation,
  useMutationState,
  useQuery,
} from "@tanstack/react-query";
import { useState } from "react";
import {
  IconActivity,
  IconBrandWindows,
  IconDeviceDesktop,
  IconFolder,
  IconFolderSearch,
  IconHandStop,
} from "@/components/icons";
import { useComputerWords } from "@/components/manage/computer-pages";
import { ComputerRetentionNotice } from "@/components/manage/computer-retention-notice";
import {
  ownerLabel,
  pendingSentence,
} from "@/components/manage/computers-page";
import { useWindowsComputerChoice } from "@/components/windows-computer/windows-computer-choice";
import type { AgentProfile } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import {
  type HostFolderGrant,
  hostAccessQueryOptions,
  requestHostFolderGrantMutationKey,
  requestHostFolderGrantMutationOptions,
  revokeHostFolderGrantMutationKey,
  revokeHostFolderGrantMutationOptions,
  stopHostAccessMutationOptions,
} from "@/lib/computers/host-access";
import { computerFleetPagesQueryOptions } from "@/lib/computers/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { failureSaid } from "@/lib/load-failure";
import { useManagePaths } from "@/lib/manage-paths";
import { queryClient } from "@/query-client";
import { Confirm } from "./computer-settings-confirm";
import { ButtonRow, LinkRow, SwitchRow, useFollow } from "./rows";

/*
 * WHAT TODAY'S COMPUTER PAGE HAS BEYOND THE DESIGN'S FRAME, in Computer settings in the design's own
 * rows, subheads and hint lines: the notice that an unused computer is about to lose its files, the
 * Bot's folders on this computer (OpenBot Desktop), its Windows computer, and, for an admin, its
 * computers in Admin, where every stop, clear, reset and update is asked on a page of its own. Every
 * read and write is the one today's page makes (computers-page.tsx, windows-computer-choice.tsx), so
 * nothing here is a second copy, and today's page is unchanged.
 */

/** The notice that the computer this Bot runs on is about to lose its files, or did (today's card). */
export function ComputerRetention({
  botId,
  computers,
}: {
  botId: string;
  computers: boolean;
}) {
  return (
    <ComputerRetentionNotice
      botId={botId}
      className="computer-settings-notice"
      enabled={computers}
    />
  );
}

/** What the folders section is asking before it changes anything. */
type FolderAsk = { kind: "revoke"; grant: HostFolderGrant } | { kind: "stop" };

/**
 * The Bot's folders on this computer, where OpenBot Desktop runs this OpenBot: each folder it may read
 * with Revoke, Choose folder, what OpenBot Desktop is still asking, and Stop folder access. Drawn only
 * where a folder can be given (the server says this is OpenBot Desktop), as today's page draws it.
 */
export function DesktopFolders({ bot }: { bot: AgentProfile }) {
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const paths = useManagePaths();
  const follow = useFollow();
  // It draws what OpenBot Desktop is still asking: a new ask shows at once.
  const host = useQuery(hostAccessQueryOptions({ showsAsks: true }));
  const request = useMutation(
    requestHostFolderGrantMutationOptions(queryClient),
  );
  const revoke = useMutation(revokeHostFolderGrantMutationOptions(queryClient));
  const stop = useMutation(stopHostAccessMutationOptions(queryClient));
  // Each press on its own, as today's page tells its rows apart.
  const requesting = useMutationState({
    filters: {
      mutationKey: requestHostFolderGrantMutationKey,
      status: "pending",
    },
    select: (write) =>
      (write.state.variables as { botId: string } | undefined)?.botId,
  }).includes(bot.id);
  const revoking = useMutationState({
    filters: {
      mutationKey: revokeHostFolderGrantMutationKey,
      status: "pending",
    },
    select: (write) =>
      (write.state.variables as { grantId: string } | undefined)?.grantId,
  });
  const [asking, setAsking] = useState<FolderAsk | null>(null);

  if (host.data?.desktop === false) return null;
  if (!host.data)
    return host.error ? (
      <>
        <h3 className="bot-settings-subhead">Folders on this computer</h3>
        <p className="bot-settings-refused" role="alert">
          {failureSaid(host.error)}
        </p>
      </>
    ) : null;
  const { connected } = host.data;
  const grants = host.data.grants.filter(
    (grant) => grant.botId === bot.id && !grant.revoked,
  );
  const waiting = host.data.pending.filter(
    (request) => request.botId === bot.id,
  );
  const ask = (next: FolderAsk) => {
    revoke.reset();
    stop.reset();
    setAsking(next);
  };

  return (
    <>
      <h3 className="bot-settings-subhead">Folders on this computer</h3>
      <p className="bot-settings-hint">
        Choose folders a Bot can read on this computer. The desktop app asks
        before each edit or command. Access ends when you stop OpenBot.
      </p>
      {connected ? null : (
        <p className="bot-settings-hint" data-tone="warning">
          The desktop app is offline. Open it to approve folders or run
          commands.
        </p>
      )}
      {request.error ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(request.error)}
        </p>
      ) : null}
      {grants.map((grant) =>
        asking?.kind === "revoke" && asking.grant.id === grant.id ? (
          <Confirm
            action="Revoke"
            bot={bot}
            error={revoke.error}
            key={grant.id}
            onCancel={() => setAsking(null)}
            onConfirm={() =>
              revoke.mutate(
                { grantId: grant.id },
                { onSuccess: () => setAsking(null) },
              )
            }
            pending={revoke.isPending}
            title={`Revoke ${bot.name}'s access to ${grant.displayName}?`}
          >
            {`${bot.name} can't read this folder anymore. You can choose it again.`}
          </Confirm>
        ) : (
          <ButtonRow
            chevron={false}
            disabled={revoking.includes(grant.id)}
            icon={IconFolder}
            key={grant.id}
            onClick={() => ask({ kind: "revoke", grant })}
            sub={
              personal
                ? "Read-only"
                : `Approved by ${ownerLabel(grant)} · Read-only`
            }
            title={grant.displayName}
            value={revoking.includes(grant.id) ? "Revoking…" : "Revoke"}
          />
        ),
      )}
      {waiting.map((one) => (
        <p
          className="bot-settings-hint"
          data-tone="warning"
          key={one.operationId}
        >
          {pendingSentence(one, personal)}
        </p>
      ))}
      <ButtonRow
        chevron={false}
        disabled={!connected || requesting}
        icon={IconFolderSearch}
        onClick={() => request.mutate({ botId: bot.id })}
        sub={requesting ? "Waiting…" : undefined}
        title="Choose folder"
      />
      {asking?.kind === "stop" ? (
        <Confirm
          action="Stop folder access"
          bot={bot}
          error={stop.error}
          onCancel={() => setAsking(null)}
          onConfirm={() =>
            stop.mutate(undefined, { onSuccess: () => setAsking(null) })
          }
          pending={stop.isPending}
          title="Stop folder access for every Bot?"
        >
          No Bot can read a folder on this computer until you choose its folders
          again.
        </Confirm>
      ) : (
        <ButtonRow
          chevron={false}
          disabled={!connected || stop.isPending}
          icon={IconHandStop}
          onClick={() => ask({ kind: "stop" })}
          sub={stop.isPending ? "Stopping…" : undefined}
          title="Stop folder access"
        />
      )}
      <p className="bot-settings-hint">
        Folders are read-only. When a Bot needs to write, the desktop app asks
        you first.
      </p>
      <LinkRow
        icon={IconActivity}
        link={paths.audit()}
        onFollow={follow}
        title={`Open ${paths.auditLabel}`}
      />
    </>
  );
}

/**
 * Whether the Bot works on the person's Windows computer instead of its browser computer, where
 * Windows computers are on, as today's section says it, with the way to that computer.
 */
export function WindowsComputer({ bot }: { bot: AgentProfile }) {
  const follow = useFollow();
  const choice = useWindowsComputerChoice(bot.id);
  if (!choice) return null;
  const { onWindows, profile, update, choose } = choice;
  return (
    <>
      <h3 className="bot-settings-subhead">Windows computer</h3>
      <SwitchRow
        disabled={update.isPending || !profile.canManage}
        on={onWindows}
        onChange={choose}
        sub={
          onWindows
            ? "This Bot uses your Windows computer instead of its browser."
            : "This Bot uses its browser. Turn this on to have it use your Windows computer instead."
        }
        title="Work on your Windows computer"
      />
      {update.error ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(update.error)}
        </p>
      ) : null}
      <LinkRow
        icon={IconBrandWindows}
        link={{ to: "/windows-computer" }}
        onFollow={follow}
        title="Open your Windows computer"
      />
    </>
  );
}

/**
 * For an admin: the Bot's computers as Admin lists them, each opening its page in Admin, where every
 * stop, clear, reset and update is asked on a page of its own. Nothing for anybody else, as today.
 */
export function AdminComputers({
  botId,
  computers,
}: {
  botId: string;
  computers: boolean;
}) {
  const follow = useFollow();
  const paths = useManagePaths();
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const admin = isOrganizationAdmin(
    useQuery(currentUserQueryOptions()).data?.role,
  );
  const fleet = useInfiniteQuery({
    ...computerFleetPagesQueryOptions({ botId }),
    enabled: admin && computers,
  });
  const words = useComputerWords(fleet.data?.pages[0]?.isolation ?? null);
  if (!admin || !computers) return null;
  const rows =
    fleet.data?.pages
      .flatMap((page) => page.computers)
      .filter((computer) => computer.botId === botId) ?? [];
  if (!fleet.error && rows.length === 0) return null;
  return (
    <>
      <h3 className="bot-settings-subhead">
        {personal ? "Its browser" : "Its computer"}
      </h3>
      {fleet.error ? (
        <p className="bot-settings-refused" role="alert">
          {failureSaid(fleet.error)}
        </p>
      ) : null}
      {rows.map((computer) => (
        <LinkRow
          icon={IconDeviceDesktop}
          key={`${computer.computer}|${computer.botId ?? ""}`}
          link={paths.computer(computer)}
          onFollow={follow}
          sub={words.stateOf(computer)}
          title={words.titleOf(computer)}
        />
      ))}
    </>
  );
}
