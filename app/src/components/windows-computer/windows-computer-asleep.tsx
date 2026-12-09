import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ComputerStarting } from "@/components/computer/computer-starting";
import { IconDeviceDesktop } from "@/components/icons";
import { PageEmpty } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { managedWords } from "@/components/windows-computer/connect-windows-computer";
import { failureSaid } from "@/lib/load-failure";
import { wakeWindowsComputerMutationOptions } from "@/lib/windows-computer/mutations";
import type { WindowsComputer } from "@/lib/windows-computer/queries";

/** Whether the Windows computer is asleep, or waking up or still being created, rather than gone or broken. */
export function asleepOrStarting(
  computer: Pick<WindowsComputer, "unavailableReason">,
): boolean {
  return (
    computer.unavailableReason === "sleeping" ||
    computer.unavailableReason === "starting"
  );
}

/**
 * An asleep Windows computer with a way to wake it, or one on its way up. An asleep one whose last wake failed
 * says so beside Wake it, in the server's words: the wake request itself was accepted, so only the machine knows.
 */
export function WindowsComputerAsleep({
  computer,
}: {
  computer: Pick<WindowsComputer, "unavailableReason" | "machine">;
}) {
  // Starting also covers a computer still being created, which takes far longer than a wake: its own words for it.
  if (computer.unavailableReason === "starting")
    return (
      <ComputerStarting
        owner="your Windows"
        said={
          computer.machine?.state === "creating"
            ? managedWords(computer.machine).description
            : "Waking it takes a minute or two."
        }
      />
    );

  // A wake request's failure is news only until the computer changes: a wake since, by a press or a Bot, or
  // the machine saying something new. Each change draws Wake it afresh, so it can't say an old request's failure.
  const machine = computer.machine;
  return (
    <WakeIt
      key={`${machine?.state ?? ""}\n${machine?.error ?? ""}`}
      machineError={machine?.error ?? null}
    />
  );
}

/** Wake it, and why the last wake failed: the request's own failure, else the machine's. */
function WakeIt({ machineError }: { machineError: string | null }) {
  const queryClient = useQueryClient();
  const wake = useMutation(wakeWindowsComputerMutationOptions(queryClient));

  // The request's own failure is the newer news; while one is on its way, the last one's is old news.
  const failed = wake.error
    ? failureSaid(wake.error)
    : wake.isPending
      ? null
      : machineError;

  return (
    <PageEmpty
      action={
        <div className="flex flex-col items-center gap-3">
          <Button
            disabled={wake.isPending}
            onClick={() => wake.mutate()}
            type="button"
          >
            {wake.isPending ? "Waking it…" : "Wake it"}
          </Button>
          {failed ? (
            <p className="text-destructive text-sm" role="alert">
              {failed}
            </p>
          ) : null}
        </div>
      }
      icon={IconDeviceDesktop}
    >
      Your Windows computer is asleep. It wakes when a Bot needs it, or now:
    </PageEmpty>
  );
}
