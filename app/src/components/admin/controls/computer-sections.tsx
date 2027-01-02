import { dateTimeFormat } from "@openbot/shared/time-text";
import { useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { useId, useState } from "react";
import { CopyButton } from "@/components/copy-button";
import { useEdition, useEditionRead } from "@/components/edition/for-a-team";
import { IconChevronRight } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { TeamCombobox } from "@/components/teams/team-combobox";
import { useTeamsNamed } from "@/components/teams/use-teams";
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
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { getPerson } from "@/lib/api/generated/people/people";
import { organizationId } from "@/lib/api/request";
import {
  useManagesWindowsComputers,
  useOffersWindowsSelfService,
} from "@/lib/deployment/queries";
import {
  removeNetworkPolicyMutationOptions,
  setNetworkPolicyMutationOptions,
  setWindowsAllowlistMutationOptions,
  terminateInactiveComputersMutationOptions,
} from "@/lib/enterprise/mutations";
import {
  type EgressRule,
  type EnterpriseOverview,
  knownNetworkScope,
  type NetworkMode,
  type NetworkPolicy,
  type NetworkScopeKind,
  windowsAllowlistQueryOptions,
} from "@/lib/enterprise/queries";
import { failureSaid, loadFailure } from "@/lib/load-failure";
import { relativeTime } from "@/lib/relative-time";
import { MISSING_TEAM, teamName } from "@/lib/teams/names";
import {
  type TeamSummary,
  teamPickerPagesQueryOptions,
} from "@/lib/teams/queries";
import { useDraft } from "@/lib/use-draft";
import { cn } from "@/lib/utils";
import {
  NotReadYet,
  ValueUnknownLine,
  valueUnknown,
} from "@/lib/value-unknown";
import {
  beingRemoved,
  createWindowsMachineMutationOptions,
  forgetWindowsMachineMutationOptions,
  type LeftBehindFailed,
  type LeftBehindMessage,
  type LeftBehindWindowsVm,
  leftBehindView,
  leftBehindWindowsVmPagesQueryOptions,
  removeWindowsMachineMutationOptions,
  updateWindowsComputerSettingsMutationOptions,
  type WindowsComputerMachine,
  windowsComputerSettingsQueryOptions,
  windowsMachinesQueryOptions,
} from "@/lib/windows-computer/machines";
import { windowsMachineSaid } from "@/lib/windows-computer/words";
import { queryClient } from "@/query-client";
import { ControlsSection } from "./controls-section";
import {
  AllowlistPreview,
  AllowlistReading,
  DescribeAllowlist,
  type WrittenAllowlist,
} from "./network-describe";

const ALLOWLIST_UNREAD =
  "Couldn't load the programs Bots may use on Windows computers. Try again in a moment.";
const MACHINES_UNREAD =
  "Couldn't load the Windows computers. Try again in a moment.";
const SELF_SERVICE_UNREAD =
  "Couldn't load who may create Windows computers. Try again in a moment.";

const MODE_NAMES: Record<NetworkMode, string> = {
  allow_all: "Allow all network access",
  defaults_plus_allowlist: "Defaults plus organization allowlist",
  allowlist_only: "Organization allowlist only",
};

/**
 * One rule per line: `example.com`, `*.corp.example`, `intranet.example 8443` or `10.0.0.0/8 443,8443`.
 *
 * A domain keeps its ports, as an IP range always has. It used to drop them, so opening a policy that
 * held `intranet.example 8443` and pressing Save widened it to every port without a word.
 */
function rulesFromText(text: string): EgressRule[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [value = "", ports] = line.split(/\s+/, 2);
      const type =
        /^[\d.:a-fA-F]+(\/\d+)?$/.test(value) &&
        /[\d]/.test(value) &&
        /[.:]/.test(value)
          ? ("cidr" as const)
          : ("domain" as const);
      return { type, value, ...(ports ? { ports } : {}) };
    });
}

function rulesToText(rules: EgressRule[]): string {
  return rules
    .map((rule) => `${rule.value}${rule.ports ? ` ${rule.ports}` : ""}`)
    .join("\n");
}

function summarizePolicy(policy: NetworkPolicy | undefined): string {
  if (!policy)
    return "No policy. Bot computers can reach anything the cluster allows";
  const count = policy.rules.length;
  return `${MODE_NAMES[policy.mode]} · ${count} ${count === 1 ? "rule" : "rules"}${policy.locked ? " · locked" : ""}`;
}

/** Admin, Computers: when an idle computer is stopped, and stopping them now. */
export function InactiveComputersSection() {
  const [daysOpen, setDaysOpen] = useState(false);
  return (
    <ControlsSection
      description="Stopping a computer ends its running Bots and keeps its disk. The Bot gets a fresh computer next session. To stop one person's computers, go to People."
      title="Idle computers"
    >
      {({ data, setSetting }) => (
        <>
          <PageRows>
            <Item
              render={
                <button onClick={() => setDaysOpen(true)} type="button" />
              }
              size="sm"
            >
              <ItemContent>
                <ItemTitle>Stop inactive computers</ItemTitle>
                <ItemDescription>
                  {data.settings.inactiveComputerDays === 0
                    ? "Off"
                    : `After ${data.settings.inactiveComputerDays} days without use`}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
          </PageRows>
          <SweepNow />
          <DaysDialog
            initial={data.settings.inactiveComputerDays}
            onClose={() => setDaysOpen(false)}
            onSave={(days) => setSetting("inactiveComputerDays", days)}
            open={daysOpen}
          />
        </>
      )}
    </ControlsSection>
  );
}

/** A program's executable name as the server keeps it (`api/openapi/admin-settings.yaml`): a file name Windows allows, no folder. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: a Windows file name may not hold a control character, so this refuses them.
const EXECUTABLE = /^[^\\/:*?"<>|\x00-\x1fA-Z]{1,250}\.exe$/;

const WINDOWS_ALLOWLIST_TITLE = "Programs Bots may use on Windows computers";

/**
 * Admin, Computers: the programs Bots may use on Windows computers.
 *
 * Off, OpenBot sends no list and each Windows computer keeps the one it was installed with, so a
 * computer connected by hand doesn't change. On, this list replaces every computer's own, even when
 * empty. A name is saved trimmed and lower case, as the computer compares it. Drawn only in the team
 * edition and where this OpenBot has Windows computers (the setting's own `available`); its address
 * is apart from the other settings, whose answer the apps already released hold closed.
 *
 * A list that can't be read says so in place, as the other sections on this page do: leaving the
 * section out would read as "this OpenBot has no Windows computers" to an admin whose list is on.
 * A program is added in a dialog from the last row, as an address is under Apps, Connectors.
 */
export function WindowsAllowlistSection() {
  const { edition, read: editionRead } = useEditionRead();
  const allowlist = useQuery({
    ...windowsAllowlistQueryOptions(),
    enabled: edition === "team",
  });
  const save = useMutation(setWindowsAllowlistMutationOptions(queryClient));
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [refused, setRefused] = useState(false);
  // Drawn only in the team edition: nothing while that is read, its line if it can't be.
  if (edition === undefined)
    return valueUnknown(editionRead) ? (
      <PageSection title={WINDOWS_ALLOWLIST_TITLE}>
        <ValueUnknownLine
          className="mt-4"
          read={editionRead}
          said={ALLOWLIST_UNREAD}
        />
      </PageSection>
    ) : null;
  if (edition !== "team") return null;
  if (allowlist.isPending)
    return (
      <PageSection title={WINDOWS_ALLOWLIST_TITLE}>
        <NotReadYet
          className="mt-4"
          loading="Loading the programs Bots may use"
          read={allowlist}
          rows={2}
          said={ALLOWLIST_UNREAD}
        />
      </PageSection>
    );
  if (allowlist.error)
    return (
      <PageSection title={WINDOWS_ALLOWLIST_TITLE}>
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(allowlist.error, ALLOWLIST_UNREAD)}
        </p>
      </PageSection>
    );
  if (!allowlist.data.available) return null;
  const { enabled, apps } = allowlist.data;
  const saving = save.isPending;
  const close = () => {
    setAdding(false);
    setName("");
    setRefused(false);
    save.reset();
  };
  const add = () => {
    const program = name.trim().toLowerCase();
    if (!EXECUTABLE.test(program)) {
      setRefused(true);
      return;
    }
    if (apps.includes(program)) {
      close();
      return;
    }
    // Only the one program added: one added or removed elsewhere since this list was read stays.
    save.mutate({ addApps: [program] }, { onSuccess: close });
  };
  return (
    <PageSection title={WINDOWS_ALLOWLIST_TITLE}>
      <PageRows>
        <Item size="sm">
          <ItemContent>
            <ItemTitle>Only the programs listed here</ItemTitle>
            <ItemDescription className="line-clamp-none">
              {!enabled
                ? "Off: each Windows computer keeps the programs it was installed with."
                : apps.length === 0
                  ? "Bots can't use any program until you add one."
                  : `Bots can use ${apps.length} ${apps.length === 1 ? "program" : "programs"} on every Windows computer.`}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label={WINDOWS_ALLOWLIST_TITLE}
              checked={enabled}
              disabled={saving}
              onCheckedChange={(next) => save.mutate({ enabled: next })}
            />
          </ItemActions>
        </Item>
        {enabled ? (
          <>
            {apps.map((program) => (
              <div key={program}>
                <Separator />
                <Item size="sm">
                  <ItemContent>
                    <ItemTitle className="line-clamp-none font-mono [overflow-wrap:anywhere]">
                      {program}
                    </ItemTitle>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      aria-label={`Remove ${program}`}
                      disabled={saving}
                      onClick={() => save.mutate({ removeApps: [program] })}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      {/* Still on the list until the server has taken it off. */}
                      {saving &&
                      save.variables &&
                      "removeApps" in save.variables &&
                      save.variables.removeApps.includes(program)
                        ? "Removing…"
                        : "Remove"}
                    </Button>
                  </ItemActions>
                </Item>
              </div>
            ))}
            <Separator />
            <Item
              render={
                <button
                  disabled={saving}
                  onClick={() => {
                    save.reset();
                    setAdding(true);
                  }}
                  type="button"
                />
              }
              size="sm"
            >
              <ItemContent>
                <ItemTitle>Add a program</ItemTitle>
                <ItemDescription>
                  By its file name, like notepad.exe.
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </ItemActions>
            </Item>
          </>
        ) : null}
      </PageRows>
      {save.error && !adding ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(save.error)}
        </p>
      ) : null}
      <Dialog
        onOpenChange={(open) => (open ? setAdding(true) : close())}
        open={adding}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add a program</DialogTitle>
            <DialogDescription>
              Bots can use it on every Windows computer.
            </DialogDescription>
          </DialogHeader>
          <form
            id="windows-program-form"
            onSubmit={(event) => {
              event.preventDefault();
              add();
            }}
          >
            <DialogBody className="mt-4 space-y-2">
              <Label htmlFor="windows-program">Program</Label>
              <Input
                aria-invalid={refused || undefined}
                autoComplete="off"
                id="windows-program"
                onChange={(event) => {
                  setName(event.target.value);
                  setRefused(false);
                }}
                placeholder="notepad.exe"
                spellCheck={false}
                value={name}
              />
              {refused ? (
                <p className="text-destructive text-sm" role="alert">
                  Enter the program's file name, like notepad.exe, without a
                  folder.
                </p>
              ) : save.error ? (
                <p className="text-destructive text-sm" role="alert">
                  {failureSaid(save.error)}
                </p>
              ) : null}
            </DialogBody>
          </form>
          <DialogFooter className="mt-4">
            <Button onClick={close} size="sm" type="button" variant="outline">
              Cancel
            </Button>
            <Button
              disabled={saving || !name.trim()}
              form="windows-program-form"
              size="sm"
              type="submit"
            >
              {saving ? "Adding…" : "Add"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PageSection>
  );
}

/**
 * The Windows computers OpenBot made for people, with where each one is, and Retry and Remove.
 *
 * Drawn only in the team edition, and not where the list isn't there (404) or OpenBot can't make
 * Windows computers here and made none. A list that can't be read says so in place, as the programs
 * section above it does. Removing asks first: it deletes the VM and its disk. Where OpenBot can't
 * make them anymore, the ones it made are listed with Forget instead, which leaves the VM in Azure.
 */
export function WindowsComputersSection() {
  const { edition, read: editionRead } = useEditionRead();
  // Only where the server says it keeps them (the deployment's `managedWindowsComputers`): nothing
  // is asked anywhere else.
  const managed = useManagesWindowsComputers();
  const machines = useQuery({
    ...windowsMachinesQueryOptions(),
    enabled: edition === "team" && managed,
  });
  // The edition and `managed` are one read: drawn only once it says so, its line if it can't.
  if (edition === undefined)
    return valueUnknown(editionRead) ? (
      <PageSection title={WINDOWS_COMPUTERS_TITLE}>
        <ValueUnknownLine
          className="mt-4"
          read={editionRead}
          said={MACHINES_UNREAD}
        />
      </PageSection>
    ) : null;
  if (edition !== "team" || !managed) return null;
  if (machines.isPending)
    return (
      <PageSection title={WINDOWS_COMPUTERS_TITLE}>
        <NotReadYet
          className="mt-4"
          loading="Loading the Windows computers"
          read={machines}
          rows={2}
          said={MACHINES_UNREAD}
        />
      </PageSection>
    );
  if (machines.error) {
    return (
      <PageSection title={WINDOWS_COMPUTERS_TITLE}>
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(machines.error, MACHINES_UNREAD)}
        </p>
      </PageSection>
    );
  }
  const available = machines.data.creation === "available";
  // Nothing to say where OpenBot can't make them and made none.
  if (!available && machines.data.machines.length === 0) return null;
  return (
    <PageSection
      description={
        available
          ? "OpenBot creates each person's Windows computer on your Azure. Removing one deletes the VM and its disk."
          : "OpenBot isn't set up to manage Windows computers on Azure anymore, so it can't create or delete them. Forgetting one leaves its VM in Azure."
      }
      title={WINDOWS_COMPUTERS_TITLE}
    >
      <WindowsSelfService />
      {machines.data.machines.length === 0 ? (
        <p className="mt-4 text-muted-foreground text-sm">
          No Windows computers yet. Create one for a person on People.
        </p>
      ) : (
        <PageRows>
          {machines.data.machines.map((machine, index) => (
            <div data-person={machine.personId} key={machine.personId}>
              {index > 0 ? <Separator /> : null}
              <WindowsComputerRow available={available} machine={machine} />
            </div>
          ))}
        </PageRows>
      )}
    </PageSection>
  );
}

const WINDOWS_COMPUTERS_TITLE = "Windows computers";

const LEFT_BEHIND_TITLE = "Left behind in Azure";

/**
 * The VMs OpenBot made and couldn't delete (`listLeftBehindWindowsVms`), so an admin can delete them in Azure before
 * they keep costing money. Read-only: OpenBot's sweep tries them again on its own, a few each round, and one deleted in
 * Azure leaves the list on a later round. Where OpenBot can't manage Windows computers anymore (the machines'
 * `creation`), nothing checks them again, so one deleted in Azure stays listed, and the intro says so.
 *
 * The same gates as Windows computers above it: the team edition and `managedWindowsComputers`, so nothing is asked
 * anywhere else. It never waits on the machines read, which only words the intro. What it shows (hidden, or the rows
 * with at most one message, and which buttons) is {@link leftBehindView}'s alone.
 */
export function LeftBehindWindowsVmsSection() {
  const edition = useEdition();
  const managed = useManagesWindowsComputers();
  const enabled = edition === "team" && managed;
  // The same read as Windows computers above, so it costs no request of its own.
  const machines = useQuery({ ...windowsMachinesQueryOptions(), enabled });
  const retry = retryWording(
    machines.isError ? undefined : machines.data?.creation,
  );
  const left = useInfiniteQuery({
    ...leftBehindWindowsVmPagesQueryOptions(retry === "keeps-checking"),
    enabled,
  });
  // Which read failed is told by the read last started (`isFetchNextPageError`), so it is only true once that read
  // has settled: while the next is on its way, the one that settled last is kept.
  const failed = useSettledFailure(
    left.isFetching
      ? undefined
      : left.isError
        ? {
            read: !left.data
              ? "first"
              : left.isFetchNextPageError
                ? "more"
                : "again",
            error: left.error,
          }
        : null,
  );
  const view = leftBehindView({
    pages: left.data?.pages,
    failed,
    fetching: left.isFetching,
    fetchingMore: left.isFetchingNextPage,
    hasNextPage: left.hasNextPage,
  });
  if (!enabled || !view.shown) return null;
  const { message, showMore, vms } = view;
  const said = message ? (
    <LeftBehindFailure
      busy={left.isFetching}
      error={failed?.error}
      message={message}
      onRetry={() => left.refetch()}
    />
  ) : null;
  return (
    <PageSection
      description={
        view.intro ? (
          <span data-retry={retry}>
            {retry === "keeps-checking"
              ? "OpenBot couldn't delete these VMs. Delete them in the Azure portal; OpenBot keeps checking and takes each one off this list once it's gone."
              : retry === "never"
                ? "OpenBot couldn't delete these VMs and can't manage Windows computers on Azure anymore, so nothing checks them again: once you delete them in the Azure portal, they stay on this list."
                : "OpenBot couldn't delete these VMs. Delete them in the Azure portal."}
          </span>
        ) : undefined
      }
      title={LEFT_BEHIND_TITLE}
    >
      {/* A failed first read or read again is said above the rows; a failed Show more or a loop, under them. */}
      {message?.said === "first" || message?.said === "again" ? said : null}
      {vms.length > 0 ? (
        <PageRows>
          {vms.map((vm, index) => (
            <div data-vm={vm.vm} key={vm.vm}>
              {index > 0 ? <Separator /> : null}
              <LeftBehindVmRow vm={vm} />
            </div>
          ))}
        </PageRows>
      ) : null}
      {message?.said === "more" || message?.said === "looped" ? said : null}
      {showMore ? (
        <Button
          aria-label={
            showMore.loading
              ? "Loading more VMs left behind"
              : "Show more VMs left behind"
          }
          className="mt-4"
          disabled={showMore.disabled}
          onClick={() => left.fetchNextPage()}
          size="sm"
          variant="outline"
        >
          {showMore.loading ? "Loading…" : "Show more"}
        </Button>
      ) : null}
    </PageSection>
  );
}

/**
 * The read of the list that failed as it last settled: `now` when no read is on its way (null: the last one worked),
 * or, while one is (`undefined`), the one kept from before it. Kept in state, set while drawing, as React's docs keep
 * what an earlier draw saw.
 */
function useSettledFailure(
  now: LeftBehindFailed | null | undefined,
): LeftBehindFailed | null {
  const [kept, keep] = useState<LeftBehindFailed | null>(null);
  if (now === undefined) return kept;
  if (now?.read !== kept?.read || now?.error !== kept?.error) keep(now);
  return now;
}

const LEFT_BEHIND_SAID: Record<LeftBehindMessage["said"], string> = {
  looped:
    "OpenBot's server sent this list in a loop, so not all of it can be shown.",
  first: "Couldn't load the VMs left behind. Try again in a moment.",
  more: "Couldn't load more VMs left behind. Press Show more to try again.",
  again:
    "Couldn't check the VMs left behind again, so this list may be out of date. Try again in a moment.",
};

/**
 * The section's one message, said in place: the server sending the list in a loop, which no retry mends, or the read
 * that failed (`data-read`). A read OpenBot is holding off on (a 503 that says when to ask again) is said in the muted
 * colours every screen uses for it, never the red kept for what failed (lib/load-failure.tsx), still as an alert as
 * the sections beside it keep it. Try again, where the message has one, reads the list again, held while any read of
 * the list is on its way (`busy`).
 */
function LeftBehindFailure({
  busy,
  error,
  message,
  onRetry,
}: {
  busy: boolean;
  error: unknown;
  message: LeftBehindMessage;
  onRetry: () => void;
}) {
  const own = LEFT_BEHIND_SAID[message.said];
  const looped = message.said === "looped";
  return (
    <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
      <p
        className={cn(
          "text-sm",
          message.held ? "text-muted-foreground" : "text-destructive",
        )}
        data-failure={looped ? "looped" : message.held ? "held" : "failed"}
        data-read={looped ? undefined : message.said}
        role="alert"
      >
        {looped ? own : loadFailure(error, own)}
      </p>
      {message.tryAgain ? (
        <Button
          disabled={busy}
          onClick={onRetry}
          size="sm"
          type="button"
          variant="outline"
        >
          Try again
        </Button>
      ) : null}
    </div>
  );
}

/**
 * What the intro says about OpenBot trying the VMs again, from the machines' `creation`: keeps checking where it can
 * still delete them ("available"), never where it can't manage Windows computers anymore ("unavailable"). It treats
 * anything else as unknown on purpose, where Windows computers reads all but "available" as unavailable: until that
 * read answers, where it failed (Windows computers says so), or for a value this app doesn't know yet (`creation` is
 * an extensible enum), the intro claims nothing about trying again.
 */
function retryWording(
  creation: string | undefined,
): "keeps-checking" | "never" | "unknown" {
  switch (creation) {
    case "available":
      return "keeps-checking";
    case "unavailable":
      return "never";
    default:
      return "unknown";
  }
}

const madeDay = dateTimeFormat({ dateStyle: "medium" });

/** One VM: its name to copy into Azure, who it was for, when it was made and last tried, and why that try failed. */
function LeftBehindVmRow({ vm }: { vm: LeftBehindWindowsVm }) {
  // No person is both "none was recorded" and "deleted since": the API doesn't say which. One with neither a name nor
  // an address has nothing to name either.
  const named = vm.person?.name || vm.person?.email;
  const who = named ? `For ${named}` : "No person on record";
  // A time that isn't a date leaves its part out: never a bare "Made", nor the raw text after "Last tried".
  const made = madeDay.format(vm.since);
  const tried = Number.isFinite(Date.parse(vm.lastTriedAt))
    ? relativeTime(vm.lastTriedAt)
    : "";
  return (
    <Item size="sm">
      <ItemContent>
        {/* A VM's name has no space to break at. */}
        <ItemTitle className="[overflow-wrap:anywhere]">{vm.vm}</ItemTitle>
        {/* Each "·" stays with the part before it, so a line that wraps starts with a part, except where one part is
            longer than the line: a long address with no space to break at breaks anywhere rather than run past the row
            on a phone. */}
        <ItemDescription className="line-clamp-none [overflow-wrap:anywhere]">
          {[who, made && `Made ${made}`, tried && `Last tried ${tried}`]
            .filter(Boolean)
            .join("\u00a0· ")}
        </ItemDescription>
        {/* The provider's reason can be long, and an Azure id has no space to break at. */}
        <ItemDescription className="line-clamp-none [overflow-wrap:anywhere]">
          {vm.error}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        <CopyButton label={`Copy ${vm.vm}`} text={vm.vm} />
      </ItemActions>
    </Item>
  );
}

const SELF_SERVICE_TITLE = "People make their own Windows computer";

/**
 * Whether people may have OpenBot make their own Windows computer (`getWindowsComputerSettings`), at the top of
 * Windows computers. Only where the deployment says `windowsComputerSelfService`: elsewhere the setting isn't there
 * (404), so nothing is drawn and nothing asked. The switch shows what the server saved, and is held while it saves.
 * A setting that can't be read says so in place, as the list under it does.
 */
function WindowsSelfService() {
  const offered = useOffersWindowsSelfService();
  const settings = useQuery({
    ...windowsComputerSettingsQueryOptions(),
    enabled: offered,
  });
  const save = useMutation(
    updateWindowsComputerSettingsMutationOptions(queryClient),
  );
  if (!offered) return null;
  if (settings.isPending)
    return (
      <NotReadYet
        className="mt-4"
        loading="Loading who may create Windows computers"
        read={settings}
        said={SELF_SERVICE_UNREAD}
      />
    );
  // Where this OpenBot can't make Windows computers now (its cloud settings taken away), nobody can create one, so a
  // switch saying a person can would be untrue; the intro of Windows computers, around it, says it can't create them
  // (from the machines' `creation`, which this assumes agrees with the setting's `available`).
  if (settings.data?.available === false) return null;
  if (settings.error)
    return (
      <p className="mt-4 text-destructive text-sm" role="alert">
        {loadFailure(settings.error, SELF_SERVICE_UNREAD)}
      </p>
    );
  return (
    <>
      <PageRows>
        <Item size="sm">
          <ItemContent>
            <ItemTitle>{SELF_SERVICE_TITLE}</ItemTitle>
            <ItemDescription className="line-clamp-none">
              On, a person can create theirs on their Windows computer page, or
              ask a Bot to and approve it. Off, only admins create them.
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <Switch
              aria-label={SELF_SERVICE_TITLE}
              checked={settings.data.selfService}
              disabled={save.isPending}
              onCheckedChange={(next) => save.mutate(next)}
            />
          </ItemActions>
        </Item>
      </PageRows>
      {save.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {failureSaid(save.error)}
        </p>
      ) : null}
    </>
  );
}

function WindowsComputerRow({
  machine,
  available,
}: {
  machine: WindowsComputerMachine;
  /** Whether OpenBot can make and delete them here. Without it, the row offers Forget, not Remove. */
  available: boolean;
}) {
  // The list names each machine's person. Only an OpenBot from before it did is asked, per row.
  const person = useQuery({
    queryKey: ["people", "one", machine.personId],
    queryFn: ({ signal }) =>
      getPerson(organizationId(), machine.personId, {
        signal,
        fallback: "Couldn't load the person.",
      }),
    enabled: !machine.person,
  });
  const named = machine.person ?? person.data?.person;
  const name = named?.name || named?.email || "this person";
  const retry = useMutation(createWindowsMachineMutationOptions(queryClient));
  const remove = useMutation(removeWindowsMachineMutationOptions(queryClient));
  const forget = useMutation(forgetWindowsMachineMutationOptions(queryClient));
  const [removing, setRemoving] = useState(false);
  const busy = retry.isPending || remove.isPending || forget.isPending;
  const refusal = retry.error ?? remove.error ?? forget.error;
  const state = windowsMachineSaid(machine);
  return (
    <>
      <Item size="sm">
        <ItemContent>
          <ItemTitle>{name}</ItemTitle>
          {/* A reason can be long, and an Azure id has no space to break at. */}
          {state ? (
            <ItemDescription className="line-clamp-none [overflow-wrap:anywhere]">
              {state}
            </ItemDescription>
          ) : null}
          {refusal ? (
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(refusal)}
            </p>
          ) : null}
        </ItemContent>
        <ItemActions>
          {available && machine.state === "failed" ? (
            <Button
              aria-label={`Retry ${name}'s Windows computer`}
              disabled={busy}
              onClick={() => {
                remove.reset();
                forget.reset();
                retry.mutate(machine.personId);
              }}
              size="sm"
              type="button"
              variant="outline"
            >
              Retry
            </Button>
          ) : null}
          {available && beingRemoved(machine) ? null : (
            <Button
              aria-label={`${available ? "Remove" : "Forget"} ${name}'s Windows computer`}
              disabled={busy}
              onClick={() => {
                retry.reset();
                remove.reset();
                forget.reset();
                setRemoving(true);
              }}
              size="sm"
              type="button"
              variant="ghost"
            >
              {available ? "Remove" : "Forget"}
            </Button>
          )}
        </ItemActions>
      </Item>
      <Dialog onOpenChange={setRemoving} open={removing}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {available ? "Remove" : "Forget"} {name}'s Windows computer?
            </DialogTitle>
            <DialogDescription>
              {available
                ? "The VM and its disk are deleted. Anything on it is lost."
                : "OpenBot can't delete the VM, so it stays in Azure and is still billed. OpenBot stops using it and disconnects it. Delete the VM in Azure yourself. Activity shows its name."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="mt-4">
            <Button
              onClick={() => setRemoving(false)}
              size="sm"
              type="button"
              variant="outline"
            >
              Cancel
            </Button>
            <Button
              onClick={() => {
                setRemoving(false);
                if (available) remove.mutate(machine.personId);
                else forget.mutate(machine.personId);
              }}
              size="sm"
              type="button"
              variant="destructive"
            >
              {available ? "Remove" : "Forget"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/** Whose network policy a row or the dialog is about. An empty id with `team` is a new team policy. */
type NetworkScope = { scopeKind: NetworkScopeKind; scopeId: string };

/** Admin, Computers: where Bot computers may connect, for the organization and per team. */
export function NetworkSection() {
  return (
    <ControlsSection
      description="Control where Bot computers can connect. Changes apply within seconds without a restart. Team policies override the organization’s policy unless it is locked."
      title="Network"
    >
      {({ data }) => <NetworkPolicies data={data} />}
    </ControlsSection>
  );
}

/**
 * The organization's policy, then each team's and each directory group's.
 *
 * A new policy is made for a team, picked by name from the organization's teams, and is saved under
 * the team's id. A directory group's policy, from before there were teams, stays listed as it was so
 * it can be opened and removed, and so does one for a team that has since been deleted.
 */
function NetworkPolicies({ data }: { data: EnterpriseOverview }) {
  const [networkScope, setNetworkScope] = useState<NetworkScope | undefined>();
  // The teams with a policy, each read on its own to name its row: never the whole organization.
  const teams = useTeamsNamed(
    data.network
      .filter((row) => row.scopeKind === "team")
      .map((row) => row.scopeId),
  );
  const known = teams.teams ?? [];
  const hasPolicy = (team: TeamSummary) =>
    data.network.some(
      (row) => row.scopeKind === "team" && row.scopeId === team.id,
    );
  // The first short page of teams says whether one is left without a policy; the picker finds the rest.
  const first = useInfiniteQuery(teamPickerPagesQueryOptions()).data?.pages[0];
  const firstWithout = first?.teams.find((team) => !hasPolicy(team));
  const organizationPolicy = data.network.find(
    (row) => row.scopeKind === "organization",
  );
  /*
   * A team's rows wait for the teams' names: a row is never titled with an id. A policy of a kind a
   * newer server names that this app doesn't know is left out, so it is never opened or sent back.
   */
  const scopedPolicies = data.network
    .filter(knownNetworkScope)
    .filter(
      (row) =>
        row.scopeKind === "group" ||
        (row.scopeKind === "team" && teams.teams !== undefined),
    );
  const titleOf = (policy: NetworkPolicy) => {
    if (policy.scopeKind === "group") return `Group: ${policy.scopeId}`;
    const name = teamName(known, policy.scopeId);
    return name === MISSING_TEAM ? name : `Team: ${name}`;
  };
  return (
    <>
      <PageRows>
        <Item
          render={
            <button
              onClick={() =>
                setNetworkScope({ scopeKind: "organization", scopeId: "" })
              }
              type="button"
            />
          }
          size="sm"
        >
          <ItemContent>
            <ItemTitle>Organization</ItemTitle>
            <ItemDescription>
              {summarizePolicy(organizationPolicy)}
            </ItemDescription>
          </ItemContent>
          <ItemActions>
            <IconChevronRight className="size-4 text-muted-foreground" />
          </ItemActions>
        </Item>
        {scopedPolicies.map((policy) => (
          <div key={`${policy.scopeKind}:${policy.scopeId}`}>
            <Separator />
            <Item
              render={
                <button
                  onClick={() =>
                    setNetworkScope({
                      scopeKind: policy.scopeKind,
                      scopeId: policy.scopeId,
                    })
                  }
                  type="button"
                />
              }
              size="sm"
            >
              <ItemContent>
                {/* A long team name wraps, and the row is a button, whose words center unless told. */}
                <ItemTitle className="text-left">{titleOf(policy)}</ItemTitle>
                <ItemDescription>{summarizePolicy(policy)}</ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 text-muted-foreground" />
              </ItemActions>
            </Item>
          </div>
        ))}
      </PageRows>
      {teams.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {loadFailure(
            teams.error,
            "Couldn't load teams. Try again in a moment.",
          )}
        </p>
      ) : null}
      {firstWithout || first?.nextCursor ? (
        <Button
          className="mt-4"
          onClick={() => setNetworkScope({ scopeKind: "team", scopeId: "" })}
          size="sm"
          variant="outline"
        >
          Add a team policy
        </Button>
      ) : null}
      {networkScope ? (
        <NetworkDialog
          data={data}
          initial={networkScope}
          firstWithout={firstWithout}
          hasPolicy={hasPolicy}
          onClose={() => setNetworkScope(undefined)}
          teams={known}
        />
      ) : null}
    </>
  );
}

function SweepNow() {
  const sweep = useMutation(terminateInactiveComputersMutationOptions());
  return (
    <div className="mt-4 flex items-center gap-3">
      <Button
        disabled={sweep.isPending}
        onClick={() => sweep.mutate()}
        size="sm"
        variant="outline"
      >
        {sweep.isPending ? "Stopping…" : "Stop inactive computers now"}
      </Button>
      {sweep.data ? (
        <span className="text-muted-foreground text-sm">
          Stopped {sweep.data.stopped.length}.
        </span>
      ) : null}
      {sweep.error ? (
        <span className="text-destructive text-sm" role="alert">
          {failureSaid(sweep.error)}
        </span>
      ) : null}
    </div>
  );
}

function NetworkDialog({
  data,
  initial,
  teams,
  firstWithout,
  hasPolicy,
  onClose,
}: {
  data: EnterpriseOverview;
  initial: NetworkScope;
  /** The teams with a policy, to name the one this dialog opened. */
  teams: TeamSummary[];
  /** The first team without a policy, chosen to start with when a new team policy is made. */
  firstWithout: TeamSummary | undefined;
  hasPolicy: (team: TeamSummary) => boolean;
  onClose: () => void;
}) {
  const existing = data.network.find(
    (row) =>
      row.scopeKind === initial.scopeKind && row.scopeId === initial.scopeId,
  );
  const [team, setTeam] = useState(initial.scopeId || firstWithout?.id || "");
  /*
   * The policy's parts as the dialog holds them over the policy as the screen reads it now
   * (use-draft.ts): a part the admin left alone follows a newer save, from another tab or another
   * admin, and a save sends only the parts the admin changed, so it never writes back the rest.
   */
  const draft = useDraft({
    mode: existing?.mode ?? ("defaults_plus_allowlist" as NetworkMode),
    rules: rulesToText(existing?.rules ?? []),
    locked: existing?.locked ?? false,
  });
  const { mode, rules, locked } = draft.values;
  const setMode = (next: NetworkMode) => draft.set("mode", next);
  const setRules = (next: string) => draft.set("rules", next);
  const setLocked = (next: boolean) => draft.set("locked", next);
  const [written, setWritten] = useState<WrittenAllowlist | null>(null);
  const save = useMutation(setNetworkPolicyMutationOptions(queryClient));
  const remove = useMutation(removeNetworkPolicyMutationOptions(queryClient));
  const scoped = initial.scopeKind !== "organization";
  const scopeId =
    initial.scopeKind === "team"
      ? team
      : initial.scopeKind === "group"
        ? initial.scopeId
        : "";
  const formId = useId();

  const entries = rulesFromText(rules);
  const edited =
    written !== null &&
    (mode !== written.mode ||
      JSON.stringify(entries) !== JSON.stringify(written.rules));
  /* The model's list, unedited, that didn't parse. Its problems are already on screen, under it. */
  const broken = written !== null && !written.check.ok && !edited;
  /*
   * The policy as the dialog holds it, replayed once it differs from the one in force. Each part of
   * the scope matters: a team's policy covers its people's Bots, and a locked organization policy
   * covers everybody's.
   */
  const unchanged =
    existing !== undefined &&
    existing.mode === mode &&
    existing.locked === locked &&
    JSON.stringify(existing.rules) === JSON.stringify(entries);
  const candidate =
    unchanged || broken || (scoped && !scopeId)
      ? null
      : { scopeKind: initial.scopeKind, scopeId, mode, rules: entries, locked };

  /* The model's list goes into the Allowlist field and its mode into Mode, where the admin reads both. */
  const takeWritten = (next: WrittenAllowlist) => {
    save.reset();
    setWritten(next);
    setMode(next.mode);
    setRules(rulesToText(next.rules));
  };

  return (
    <Dialog onOpenChange={(open) => (open ? undefined : onClose())} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {initial.scopeKind === "organization"
              ? "Organization network policy"
              : initial.scopeKind === "team"
                ? "Team network policy"
                : "Group network policy"}
          </DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4 space-y-4 overflow-y-auto">
          {/* The submit button is in the footer and reaches this form by id, so DialogBody stays a
              direct child of DialogContent and keeps scrolling. */}
          <form
            id={formId}
            onSubmit={(event) => {
              event.preventDefault();
              if (broken) return;
              const { rules: rulesChanged, ...otherChanges } = draft.changes;
              const changes = {
                ...otherChanges,
                ...(rulesChanged === undefined
                  ? {}
                  : { rules: rulesFromText(rulesChanged) }),
              };
              // A policy that is already as the dialog holds it has nothing to save.
              if (existing && Object.keys(changes).length === 0) {
                onClose();
                return;
              }
              save.mutate(
                {
                  scopeKind: initial.scopeKind,
                  scopeId,
                  policy: { mode, rules: entries, locked },
                  ...(existing ? { changes } : {}),
                  ...(written
                    ? {
                        authoring: {
                          source: "english" as const,
                          text: written.text,
                        },
                      }
                    : {}),
                },
                { onSuccess: onClose },
              );
            }}
          >
            <FieldGroup>
              {initial.scopeKind === "team" && !initial.scopeId ? (
                <Field>
                  <FieldLabel>Team</FieldLabel>
                  <FieldDescription>
                    The policy covers the Bots of the people in this team, and
                    in the teams beneath it.
                  </FieldDescription>
                  {/* A new team policy is for a team that has none yet: one that has is opened from its row. */}
                  <TeamCombobox
                    label="Team"
                    offer={(candidate) => !hasPolicy(candidate)}
                    onChange={(chosen) => setTeam(chosen?.id ?? "")}
                    value={team || null}
                  />
                </Field>
              ) : scoped ? (
                <p className="text-muted-foreground text-sm">
                  {initial.scopeKind === "group"
                    ? `This policy is for the directory group ${initial.scopeId}. You can change or remove it here. Make new policies for a team.`
                    : teams.some((one) => one.id === initial.scopeId)
                      ? `This policy covers the Bots of the people in ${teamName(teams, initial.scopeId)}, and in the teams beneath it.`
                      : "This team no longer exists, so its policy covers nobody. You can remove it."}
                </p>
              ) : null}
              <DescribeAllowlist onWritten={takeWritten} />
              <Field>
                <FieldLabel>Mode</FieldLabel>
                <Select
                  onValueChange={(value) => setMode(value as NetworkMode)}
                  value={mode}
                >
                  <SelectTrigger aria-label="Mode">
                    <SelectValue>{MODE_NAMES[mode]}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectGroup>
                      {(Object.keys(MODE_NAMES) as NetworkMode[]).map(
                        (option) => (
                          <SelectItem key={option} value={option}>
                            {MODE_NAMES[option]}
                          </SelectItem>
                        ),
                      )}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              <Field>
                <FieldLabel htmlFor="network-rules">Allowlist</FieldLabel>
                <FieldDescription>
                  One per line. A domain covers its subdomains. *.name covers
                  only subdomains. Either can list ports. Defaults are{" "}
                  {data.defaultDestinations.slice(0, 4).join(", ")} and{" "}
                  {data.defaultDestinations.length - 4} more package and source
                  hosts.
                </FieldDescription>
                <Textarea
                  className="font-mono text-xs"
                  id="network-rules"
                  onChange={(event) => setRules(event.target.value)}
                  placeholder={
                    "example.com\n*.corp.example\n10.0.0.0/8 443,5432"
                  }
                  rows={8}
                  value={rules}
                />
                {written ? (
                  <AllowlistReading edited={edited} written={written} />
                ) : null}
              </Field>
              <AllowlistPreview candidate={candidate} />
              {initial.scopeKind === "organization" ? (
                <div className="flex items-center justify-between gap-4">
                  <Label htmlFor="network-locked">
                    Lock so teams can't replace this policy
                  </Label>
                  <Switch
                    checked={locked}
                    id="network-locked"
                    onCheckedChange={setLocked}
                  />
                </div>
              ) : null}
            </FieldGroup>
          </form>
          {(save.error ?? remove.error) ? (
            <p className="text-destructive text-sm" role="alert">
              {failureSaid(save.error ?? remove.error)}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          {existing ? (
            <Button
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(
                  { scopeKind: initial.scopeKind, scopeId },
                  { onSuccess: onClose },
                )
              }
              size="sm"
              type="button"
              variant="destructive"
            >
              Remove policy
            </Button>
          ) : null}
          <Button onClick={onClose} size="sm" type="button" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={save.isPending || broken || (scoped && !scopeId)}
            form={formId}
            size="sm"
            type="submit"
          >
            {save.isPending ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DaysDialog({
  open,
  initial,
  onSave,
  onClose,
}: {
  open: boolean;
  initial: number;
  onSave: (days: number) => void;
  onClose: () => void;
}) {
  const [days, setDays] = useState(String(initial));
  const parsed = Number(days);
  const valid = Number.isInteger(parsed) && parsed >= 0 && parsed <= 3650;
  return (
    <Dialog
      onOpenChange={(next) => (next ? setDays(String(initial)) : onClose())}
      open={open}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Stop inactive computers</DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4 space-y-2">
          <Label htmlFor="inactive-days">Days without use</Label>
          <Input
            id="inactive-days"
            inputMode="numeric"
            onChange={(event) => setDays(event.target.value)}
            value={days}
          />
          <p className="text-muted-foreground text-xs">
            0 turns it off. Checked hourly.
          </p>
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" type="button" variant="outline">
            Cancel
          </Button>
          <Button
            disabled={!valid}
            onClick={() => {
              onSave(parsed);
              onClose();
            }}
            size="sm"
            type="button"
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
