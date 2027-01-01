import { useMutation, useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { OpenBotUpdateNotice } from "@/components/admin/openbot-update-notice";
import { CopyButton } from "@/components/copy-button";
import {
  IconAlertTriangle,
  IconCalendarTime,
  IconCircleCheck,
  IconClock,
  IconCloudCog,
  IconCloudOff,
  IconFingerprint,
  IconHeartbeat,
  IconInfoCircle,
  IconLock,
  IconTag,
  IconTool,
} from "@/components/icons";
import {
  PageCard,
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { WithContactLink } from "@/components/licence/when-ended";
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
import { Separator } from "@/components/ui/separator";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { useBilling } from "@/lib/licence/use-billing";
import {
  CONNECT,
  needsConnecting,
  newlyPaid,
  STAYS_CONNECTED,
} from "@/lib/licence/billing-words";
import { licenceKeys, licenceQueryOptions } from "@/lib/licence/queries";
import { LICENSE_PATH } from "@/lib/licence/words";
import { inBackground } from "@/lib/in-background";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import {
  helmLines,
  MANAGEMENT_SENTENCE,
  UPGRADES_SETUP_URL,
  windowText,
} from "@/lib/management/format";
import {
  cancelManagementMutationOptions,
  startManagementMutationOptions,
} from "@/lib/management/mutations";
import {
  asksForManagement,
  type ManagementStatus,
  managementKeys,
  managementQueryOptions,
} from "@/lib/management/queries";
import {
  ALSO_SHARED,
  NEVER_SHARED,
  SHARED_FOR_THE_BILL,
  SHARED_ON_A_TRIAL,
  type Shared,
  sharedOnThePlan,
} from "@/lib/management/sharing";
import { relativeTime } from "@/lib/relative-time";
import { queryClient } from "@/query-client";

export const Route = createFileRoute("/_authed/admin/management")({
  component: ManagementPage,
});

const TITLE = "Managed updates";
const DESCRIPTION = MANAGEMENT_SENTENCE;

/**
 * What CopilotKit gets, said before Connect. The agent OpenBot's chart installs sends the first
 * sentence's part alone; the one that runs upgrades sends the rest (docs/managed-upgrades.md).
 */
const CONSENT =
  "CopilotKit sees this install's license, address and versions, and which parts are healthy. Once upgrades are set up, it also gets health metrics and usage counts, and upgrades OpenBot during a maintenance window. It never gets conversations or files.";
/** Who sets the window and its default (the service's DEFAULT_WINDOW, set per install by its operators). */
const WINDOW_AGREED =
  "The window is agreed with CopilotKit; the default is Tuesdays, 14:00 to 18:00 UTC.";
/** Where to ask for managed updates: CopilotKit's own contact page, linked from copilotkit.ai. */
const CONTACT_URL = "https://www.copilotkit.ai/contact-us";
const NOT_ENTITLED = "Your license doesn't include managed updates.";
const APPROVE_STEP =
  "Open the approval page and sign in to CopilotKit as an admin of the organization your license belongs to. Check the code matches, then approve it. This page moves on by itself.";
/** Where OpenBot's chart installs the agent: approving is the only step, with no command to run. */
const APPROVE_ONLY_STEP =
  "Open the approval page and sign in to CopilotKit as an admin of the organization your license belongs to. Check the code matches, then approve it. OpenBot then connects by itself, with nothing to install.";
const INSTALL_STEP =
  "Run this command where kubectl reaches OpenBot's cluster. It holds nothing secret. This page updates itself when the agent reports in.";
/** Where OpenBot's chart installs the agent and the last try failed: it tries again by itself. */
const TRIES_AGAIN = "OpenBot tries again every hour. Connect to try now.";
/**
 * The agent OpenBot's chart installed is collecting its certificate. A server that connects by its
 * licence alone (before every connection needed an admin's approval) comes here with no code, so
 * the line says the code is approved only when this page showed one waiting first.
 */
const CONNECTING = "OpenBot is connecting. This page updates itself.";
const CONNECTING_APPROVED =
  "The code is approved, and OpenBot is connecting. This page updates itself.";
const PLAN_PAID = "Your plan is paid.";
/** On the monthly plan, once it is paid: the last step, and what comes of it. */
const PAID_CONNECT = `${PLAN_PAID} Press ${CONNECT}, then approve the code. Your license then renews by itself.`;
/**
 * How the server's sentence starts once the service has ended the connection. It comes with no code of its
 * own, so it is known by its words: in any others it is shown as every failure is.
 */
const NO_LONGER_KNOWN =
  "The managed updates service no longer knows this OpenBot.";
const TURNED_OFF =
  "Managed updates are off, so OpenBot doesn't connect by itself. Connect to turn them back on.";
const UPGRADES_NOT_SET_UP = "Needs a one-time setup in the cluster.";

const APPROVE_FLOW =
  "To connect, you approve a code with the CopilotKit account your license is under, then install the management agent with one Helm command.";

type Confirming = "disconnect" | "stop-approved" | "stop-connecting";

/**
 * Admin, Managed updates: connecting a self-hosted OpenBot to CopilotKit's management service, in
 * four states the server decides (lib/management/queries.ts). Product copy never names CopilotKit
 * alone (openbot-copy), so the screen says managed updates and OpenBot by CopilotKit. Not connected
 * offers Connect. Waiting for approval shows the code and the page to confirm it on, where an admin
 * signs in with the account the licence is under (not their OpenBot sign-in). Waiting for the agent
 * shows the one Helm command, which holds nothing secret: the agent collects its one-time token from
 * OpenBot. Connected shows the agent's last heartbeat and version, says Not reporting when the server
 * says the agent has gone quiet, and offers Disconnect for after the agent is uninstalled. The page
 * asks again every few seconds while it waits on somebody, and every half minute while connected.
 *
 * On a trial licence (`sharingRequired` on getLicence) OpenBot always reports to CopilotKit: the page
 * says what is and is never shared, and offers no Stop, Cancel or Disconnect, which the server would
 * refuse. That is settled as OpenBot starts, so one that has become paid since says to restart it. Nothing is drawn until the licence is known, so a trial never sees one and then loses it.
 *
 * Where management doesn't apply (the personal edition, OpenBot Cloud, another organization) the
 * server answers 404 and the page says so, with nothing to press; the rail doesn't list it there.
 */
export function ManagementPage() {
  const capabilities = useQuery(deploymentCapabilitiesQueryOptions());
  const asks = asksForManagement(capabilities);
  const management = useQuery({ ...managementQueryOptions(), enabled: asks });
  const readsLicence = asks && capabilities.data?.licenceStatus === true;
  const licence = useQuery({
    ...licenceQueryOptions(),
    enabled: readsLicence,
  });
  // A licence that couldn't be read hides nothing: the server refuses what a trial can't do.
  const trialRequires = licence.data?.sharingRequired === true;
  // On a license with a billing state the same holds: a payment reaches this OpenBot through here.
  const {
    billing: plan,
    status: billing,
    isPending: billingPending,
  } = useBilling();
  const onPlan = billing !== "none";
  const paidNotConnected = needsConnecting(plan);
  // Its key has ended with nothing paid: Connect is refused until somebody pays.
  const payFirst =
    (billing === "locked" || billing === "trial") &&
    plan?.connected === false &&
    Date.parse(licence.data?.expiresAt ?? "") <= Date.now();
  const required = trialRequires || onPlan;
  // Locked because the trial ended is still a trial: nothing it shares changes until it is paid for.
  const onPlanTrial =
    billing === "trial" ||
    (billing === "locked" && licence.data?.kind === "trial");
  const start = useMutation(startManagementMutationOptions(queryClient));
  const cancel = useMutation(cancelManagementMutationOptions(queryClient));
  const failure = start.error ?? cancel.error;
  // A refusal said before the plan was paid, or before it locked, isn't true after: what this page holds is
  // forgotten, and the server, which leaves out one that no longer holds, is asked again.
  const { reset: forgetStart } = start;
  const { reset: forgetCancel } = cancel;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `billing` is what it runs again for.
  useEffect(() => {
    if (!onPlan) return;
    forgetStart();
    forgetCancel();
    inBackground(
      queryClient.invalidateQueries(
        { queryKey: managementKeys.all },
        { cancelRefetch: false },
      ),
    );
  }, [billing, forgetCancel, forgetStart, onPlan]);
  // Disconnect, and Stop once the code is approved or while connecting by itself, all ask first.
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  // Whether this connection went through a code: the page showed one waiting for approval. Only
  // then does Connecting say the code is approved. Forgotten once nothing is under way, so a later
  // Connect that goes straight to connecting doesn't claim a code.
  const state = management.data?.applies
    ? management.data.status.state
    : undefined;
  const [codeShown, setCodeShown] = useState(false);
  const shown =
    state === "waiting-for-approval"
      ? true
      : state === "connecting" || state === "waiting-for-agent"
        ? codeShown
        : false;
  if (shown !== codeShown) setCodeShown(shown);
  // Approved while this page waited: the billing state says so too, and what asks to connect is gone.
  const taken =
    state === "waiting-for-agent" ||
    state === "connecting" ||
    state === "connected";
  const unheard = plan?.connected === false;
  useEffect(() => {
    if (taken && unheard)
      inBackground(
        queryClient.invalidateQueries({ queryKey: licenceKeys.all }),
      );
  }, [taken, unheard]);

  // Where the server would answer 404 (the personal edition, OpenBot Cloud, another organization):
  // said without asking it.
  const notHere = !capabilities.isPending && !asks;
  if (
    !notHere &&
    (management.isPending ||
      (readsLicence && (licence.isPending || billingPending)))
  )
    return <PageShell title={TITLE}>{null}</PageShell>;
  if (!notHere && management.error)
    return (
      <PageShell description={DESCRIPTION} title={TITLE}>
        <Notice>
          {loadFailure(
            management.error,
            "Couldn't load managed updates. Try again in a moment.",
          )}
        </Notice>
      </PageShell>
    );
  if (notHere || !management.data?.applies)
    return (
      <PageShell title={TITLE}>
        <OpenBotUpdateNotice className="mb-1" onManagementPage />
        <PageEmpty icon={IconCloudCog} title="Not available here">
          Managed updates are for OpenBot that your company runs in its own
          cluster. Ask whoever runs OpenBot about them.
        </PageEmpty>
      </PageShell>
    );

  const status = management.data.status;
  const byChart = status.agentInstalledByChart === true;
  const connectButton = (
    <Button disabled={start.isPending} onClick={() => start.mutate()}>
      {start.isPending ? "Connecting…" : "Connect"}
    </Button>
  );
  const notEntitled =
    status.state === "not-connected" && status.lastErrorCode === "not-entitled";
  // Where the chart installs the agent, OpenBot asked by itself: stopping it is turning managed
  // updates off, which asks first, as Stop does while it connects.
  const cancelButton = required ? null : byChart ? (
    <Button
      disabled={cancel.isPending}
      onClick={() => setConfirming("stop-connecting")}
      size="sm"
      variant="outline"
    >
      {cancel.isPending ? "Stopping…" : "Stop"}
    </Button>
  ) : (
    <Button
      disabled={cancel.isPending}
      onClick={() =>
        status.state === "waiting-for-agent"
          ? setConfirming("stop-approved")
          : cancel.mutate()
      }
      size="sm"
      variant="outline"
    >
      {cancel.isPending ? "Cancelling…" : "Cancel"}
    </Button>
  );
  // Just paid for, a connection that had ended is only why Connect is there to press: said under the good
  // news, and no error. A press that fails still is one.
  const endedBefore =
    !failure &&
    status.state === "not-connected" &&
    paidNotConnected &&
    newlyPaid(plan, Date.now()) &&
    status.lastError?.startsWith(NO_LONGER_KNOWN) === true;
  // The not-entitled refusal is the state itself below, so it isn't said twice. A refused press is
  // drawn through the shared rule, so a hold is said calmly.
  const notice =
    notEntitled || endedBefore
      ? null
      : failure
        ? failureSaid(failure)
        : status.lastError;

  return (
    <PageShell description={DESCRIPTION} title={TITLE}>
      {/* 12px to what follows, as stacked blocks are: the rows and the empty state bring 8px. */}
      <OpenBotUpdateNotice className="mb-1" onManagementPage />
      {notice ? (
        <Notice>
          <WithContactLink>{notice}</WithContactLink>
        </Notice>
      ) : null}
      {status.state === "connecting" ? (
        <PageEmpty
          action={
            required ? undefined : (
              <Button
                disabled={cancel.isPending}
                onClick={() => setConfirming("stop-connecting")}
                size="sm"
                variant="outline"
              >
                {cancel.isPending ? "Stopping…" : "Stop"}
              </Button>
            )
          }
          icon={IconCloudCog}
          title="Connecting"
        >
          {required ? null : `${CONSENT} ${WINDOW_AGREED} `}
          <span data-management-connecting={codeShown ? "code-approved" : ""}>
            {codeShown ? CONNECTING_APPROVED : CONNECTING}
          </span>
        </PageEmpty>
      ) : status.state === "opted-out" ? (
        <PageEmpty
          action={connectButton}
          icon={IconCloudOff}
          title="Turned off"
        >
          {TURNED_OFF} {CONSENT} {WINDOW_AGREED}
        </PageEmpty>
      ) : status.state === "waiting-for-approval" ? (
        <WaitingForApproval
          byChart={byChart}
          cancelButton={cancelButton}
          status={status}
        />
      ) : status.state === "waiting-for-agent" ? (
        <WaitingForAgent cancelButton={cancelButton} status={status} />
      ) : status.state === "connected" ? (
        <Connected
          disconnectButton={
            required ? null : (
              <Button
                disabled={cancel.isPending}
                onClick={() => setConfirming("disconnect")}
                size="sm"
                variant="outline"
              >
                {cancel.isPending ? "Disconnecting…" : "Disconnect"}
              </Button>
            )
          }
          byChart={byChart}
          status={status}
        />
      ) : notEntitled ? (
        // No Connect: it would fail the same way until the licence includes managed updates.
        <PageEmpty icon={IconLock} title="Not in your license">
          {NOT_ENTITLED} To add them, get in touch at{" "}
          <a
            className="underline underline-offset-2"
            href={CONTACT_URL}
            rel="noreferrer"
            target="_blank"
          >
            copilotkit.ai/contact-us
          </a>
          .
        </PageEmpty>
      ) : (
        <PageEmpty
          action={connectButton}
          icon={IconCloudCog}
          title="Not connected"
        >
          {required ? null : `${CONSENT} ${WINDOW_AGREED} `}
          {payFirst ? (
            <>
              This OpenBot's license has ended, so pay for your plan first, from{" "}
              <Link className="underline underline-offset-2" to={LICENSE_PATH}>
                License
              </Link>
              . Then press {CONNECT} here.
            </>
          ) : paidNotConnected ? (
            <>
              {byChart ? PAID_CONNECT : `${PLAN_PAID} ${APPROVE_FLOW}`}
              {endedBefore ? (
                <span className="mt-2 block">
                  {/* The line above already says to press Connect, where the chart installs the agent. */}
                  {byChart ? NO_LONGER_KNOWN : status.lastError}
                </span>
              ) : null}
            </>
          ) : byChart ? (
            TRIES_AGAIN
          ) : (
            APPROVE_FLOW
          )}
        </PageEmpty>
      )}
      {trialRequires && (!onPlan || onPlanTrial) ? (
        <RequiredOnATrial
          onPlan={onPlan}
          paidNow={!onPlan && licence.data?.kind === "paid"}
        />
      ) : onPlan ? (
        <>
          <SharedOnThePlan
            startedOnATrial={trialRequires}
            upgradesOn={status.upgrades === "on"}
          />
          <PageSection description={STAYS_CONNECTED} title="Disconnect" />
        </>
      ) : null}
      <ConfirmDialog
        byChart={byChart}
        confirming={confirming}
        onClose={() => setConfirming(null)}
        onConfirm={() => {
          setConfirming(null);
          cancel.mutate();
        }}
      />
    </PageShell>
  );
}

/**
 * Disconnect, Stop once the code is approved, or Stop while OpenBot connects by itself. With the
 * agent OpenBot's chart installs, Connect turns managed updates back on, and OpenBot asks again.
 */
function ConfirmDialog({
  byChart,
  confirming,
  onClose,
  onConfirm,
}: {
  byChart: boolean;
  confirming: Confirming | null;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const disconnect = confirming === "disconnect";
  const again = byChart
    ? "Connect turns them back on."
    : "Connecting again needs a new code and a new approval.";
  const description = disconnect
    ? `OpenBot stops getting managed updates, and you upgrade it yourself. ${again}`
    : confirming === "stop-connecting"
      ? "OpenBot stops connecting and doesn't try again by itself. Connect turns managed updates back on."
      : "The code is already approved. Stopping forgets it, and connecting again needs a new code and a new approval.";
  return (
    <Dialog
      onOpenChange={(open) => (open ? undefined : onClose())}
      open={confirming !== null}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {disconnect ? "Disconnect managed updates?" : "Stop connecting?"}
          </DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4">
          <DialogDescription>{description}</DialogDescription>
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" type="button" variant="outline">
            {disconnect ? "Keep managed updates" : "Keep connecting"}
          </Button>
          <Button
            onClick={onConfirm}
            size="sm"
            type="button"
            variant="destructive"
          >
            {disconnect ? "Disconnect" : "Stop connecting"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * What a trial shares and never shares, where a paid licence has its way to turn it off. A trial that
 * became paid while OpenBot runs (`paidNow`) keeps to it until OpenBot next starts, so it says that.
 */
function RequiredOnATrial({
  onPlan,
  paidNow,
}: {
  /** On the monthly plan's trial, which also shares what its bill is worked out from. */
  onPlan: boolean;
  paidNow: boolean;
}) {
  return (
    <SharedWithCopilotKit
      description={
        paidNow
          ? "Your license is paid now, but OpenBot started on a trial and still shares this with CopilotKit. Restart OpenBot once, and you can turn it off."
          : onPlan
            ? "On a trial license, OpenBot always shares this with CopilotKit."
            : "On a trial license, OpenBot always shares this with CopilotKit, and a paid license can turn it off."
      }
      shared={
        onPlan ? [...SHARED_ON_A_TRIAL, SHARED_FOR_THE_BILL] : SHARED_ON_A_TRIAL
      }
      title={paidNow ? "Shared until OpenBot restarts" : "Required on a trial"}
    />
  );
}

/**
 * What the monthly plan goes on sharing once it is paid for: the report its bill is worked out from,
 * and what every connected OpenBot does. The counts and health metrics a trial sends go on too until
 * a server that started on the trial restarts, and wherever upgrades are set up.
 */
function SharedOnThePlan({
  startedOnATrial,
  upgradesOn,
}: {
  startedOnATrial: boolean;
  upgradesOn: boolean;
}) {
  const countsToo = upgradesOn
    ? " Upgrades are set up, so it shares health metrics, usage counts and token counts too, unless a setting in your install turns them off."
    : startedOnATrial
      ? " It started on a trial, so it shares health metrics, usage counts and token counts too, until it restarts."
      : "";
  return (
    <SharedWithCopilotKit
      description={`OpenBot shares this with CopilotKit for as long as it's on the monthly plan.${countsToo}`}
      shared={sharedOnThePlan(upgradesOn || startedOnATrial)}
      title="Shared on the monthly plan"
    />
  );
}

/** Everything OpenBot shares here, row by row, then what the runtime sends and what is never sent. */
function SharedWithCopilotKit({
  title,
  description,
  shared,
}: {
  title: string;
  description: string;
  shared: readonly Shared[];
}) {
  return (
    <>
      <PageSection description={description} title={title}>
        <PageRows>
          {shared.map((row, index) => (
            <div key={row.title}>
              <Item size="sm">
                <ItemContent>
                  <ItemTitle>{row.title}</ItemTitle>
                  <ItemDescription className="line-clamp-none">
                    {row.description}
                  </ItemDescription>
                </ItemContent>
              </Item>
              {index !== shared.length - 1 && <Separator />}
            </div>
          ))}
        </PageRows>
      </PageSection>
      <PageSection description={ALSO_SHARED} title="Also shared" />
      <PageSection description={NEVER_SHARED} title="Never shared" />
    </>
  );
}

/** Something went wrong, in the server's own sentence. */
function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-destructive text-sm" role="alert">
      {children}
    </p>
  );
}

/**
 * The code to approve. Where OpenBot's chart installs the agent, OpenBot asked by itself and
 * approving is the only step; otherwise the Helm command follows (step 2 of 2).
 */
function WaitingForApproval({
  byChart,
  status,
  cancelButton,
}: {
  byChart: boolean;
  status: ManagementStatus;
  cancelButton: React.ReactNode;
}) {
  const page = status.verificationUriComplete ?? status.verificationUri;
  return (
    <PageSection
      description={byChart ? APPROVE_ONLY_STEP : APPROVE_STEP}
      title={byChart ? "Approve the code" : "Step 1 of 2: approve the code"}
    >
      <PageCard
        className="mt-4"
        footer={
          <>
            {cancelButton}
            {page ? (
              <Button
                render={<a href={page} rel="noreferrer" target="_blank" />}
                size="sm"
              >
                Open the approval page
              </Button>
            ) : null}
          </>
        }
      >
        <div className="flex items-start justify-between gap-4">
          <div className="grid gap-1">
            <span className="text-muted-foreground text-xs">Your code</span>
            <code
              className="font-mono font-semibold text-3xl tracking-widest"
              data-management-code=""
            >
              {status.userCode}
            </code>
          </div>
          {status.userCode ? (
            <CopyButton label="Copy the code" text={status.userCode} />
          ) : null}
        </div>
        {status.installName ? (
          <p className="mt-3 text-muted-foreground text-sm">
            Install name{" "}
            <span className="font-medium text-foreground">
              {status.installName}
            </span>
          </p>
        ) : null}
        {status.expiresAt ? (
          <p className="mt-3 flex items-center gap-1.5 text-muted-foreground text-sm">
            <IconClock className="size-4" />
            The code expires {relativeTime(status.expiresAt)}.
          </p>
        ) : null}
      </PageCard>
    </PageSection>
  );
}

function WaitingForAgent({
  status,
  cancelButton,
}: {
  status: ManagementStatus;
  cancelButton: React.ReactNode;
}) {
  return (
    <PageSection
      description={INSTALL_STEP}
      title="Step 2 of 2: install the management agent"
    >
      <PageCard className="mt-4" footer={cancelButton}>
        <div className="flex items-start gap-3">
          <pre
            className="min-w-0 flex-1 whitespace-pre-wrap break-words rounded bg-muted px-3 py-2 font-mono text-xs leading-relaxed"
            data-management-helm=""
          >
            {status.helmCommand ? helmLines(status.helmCommand) : null}
          </pre>
          {status.helmCommand ? (
            <CopyButton
              label="Copy the command"
              text={helmLines(status.helmCommand)}
            />
          ) : null}
        </div>
        {/* On a build that isn't a release, the server's sentence about which agent this installs. */}
        {status.helmCommandNote ? (
          <p className="mt-3 flex items-start gap-1.5 text-muted-foreground text-sm">
            <IconInfoCircle className="mt-0.5 size-4 shrink-0" />
            {status.helmCommandNote}
          </p>
        ) : null}
        {status.installId ? (
          <p className="mt-3 text-muted-foreground text-sm">
            Install ID <span className="font-mono">{status.installId}</span>
          </p>
        ) : null}
      </PageCard>
    </PageSection>
  );
}

function Connected({
  byChart,
  status,
  disconnectButton,
}: {
  byChart: boolean;
  status: ManagementStatus;
  /** Null on a trial licence, which can't disconnect. */
  disconnectButton: React.ReactNode;
}) {
  // In this state the server sets lastError only when the agent has stopped reporting in; the
  // notice at the top of the page carries its sentence.
  const reporting = !status.lastError;
  const rows: {
    title: string;
    value: string;
    icon: React.ComponentType;
    mono?: boolean;
    description?: React.ReactNode;
  }[] = [
    {
      title: "Status",
      value: reporting ? "Connected" : "Not reporting",
      icon: reporting ? IconCircleCheck : IconAlertTriangle,
    },
    {
      title: "Last heartbeat",
      value: status.lastHeartbeatAt
        ? relativeTime(status.lastHeartbeatAt)
        : "Not yet",
      icon: IconHeartbeat,
    },
    {
      title: "Agent version",
      value: status.agentVersion ?? "Not reported",
      icon: IconTag,
    },
    ...(status.upgrades === "on" || status.upgrades === "not-set-up"
      ? [
          {
            title: "Upgrades",
            value: status.upgrades === "on" ? "On" : "Not set up",
            icon: IconTool,
            description:
              status.upgrades === "not-set-up" ? (
                <>
                  {UPGRADES_NOT_SET_UP}{" "}
                  <a
                    className="underline underline-offset-2"
                    href={UPGRADES_SETUP_URL}
                    rel="noreferrer"
                    target="_blank"
                  >
                    How to set up upgrades
                  </a>
                </>
              ) : undefined,
          },
        ]
      : []),
    {
      title: "Maintenance window",
      value: status.window ? windowText(status.window) : "Not reported yet",
      icon: IconCalendarTime,
    },
    {
      title: "Install ID",
      value: status.installId ?? "",
      icon: IconFingerprint,
      mono: true,
    },
  ];
  return (
    <>
      <PageRows>
        {rows.map((row, index) => (
          <div key={row.title}>
            <Item size="sm">
              <ItemContent>
                <ItemTitle>{row.title}</ItemTitle>
                {row.description ? (
                  <ItemDescription>{row.description}</ItemDescription>
                ) : null}
              </ItemContent>
              <ItemActions>
                <span
                  className={
                    row.mono
                      ? "font-mono text-muted-foreground text-xs"
                      : "text-muted-foreground text-sm"
                  }
                >
                  {row.value}
                </span>
              </ItemActions>
            </Item>
            {index !== rows.length - 1 && <Separator />}
          </div>
        ))}
      </PageRows>
      {disconnectButton === null ? null : byChart ? (
        // The chart's agent: nothing to uninstall. Disconnect stops managed updates on its own.
        <PageSection
          action={disconnectButton}
          description="Managed updates stop, and you upgrade OpenBot yourself. Connect turns them back on."
          title="Turn off managed updates"
        />
      ) : status.agentRemovedWithChart === true ? (
        // The chart's agent, removed with OpenBot's release when management was turned off with
        // Helm: there is no openbot-agent release, so no uninstall command. Disconnect finishes.
        <PageSection
          action={disconnectButton}
          description={REMOVED_WITH_CHART}
          title="Disconnect"
        />
      ) : (
        <PageSection
          description="Uninstall the management agent with Helm, then choose Disconnect. OpenBot keeps running as it is, and you upgrade it yourself from then on."
          title="Disconnect"
        >
          <PageCard className="mt-4" footer={disconnectButton}>
            <div className="flex items-start gap-3">
              <pre className="min-w-0 flex-1 whitespace-pre-wrap break-words rounded bg-muted px-3 py-2 font-mono text-xs leading-relaxed">
                {UNINSTALL}
              </pre>
              <CopyButton label="Copy the uninstall command" text={UNINSTALL} />
            </div>
          </PageCard>
        </PageSection>
      )}
    </>
  );
}

/** For an agent installed as its own Helm release (the Helm command, or the release that runs upgrades). */
const UNINSTALL = "helm uninstall openbot-agent --namespace openbot-system";
const REMOVED_WITH_CHART =
  "Turning management off with Helm removed the management agent along with OpenBot's own release, so there is nothing to uninstall. Choose Disconnect to finish. OpenBot keeps running as it is, and you upgrade it yourself from then on.";
