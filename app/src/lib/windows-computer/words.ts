import type { WindowsComputerMachine } from "@/lib/api/generated/model";

/**
 * Where a Windows computer OpenBot manages is, in the words an admin's row says it in: Admin >
 * Computers and Admin > People both say it this way. `machine.error` is the provider's reason
 * (`api/openapi/windows-computer.yaml`), and it is said wherever it is set: why creating or removing
 * it failed, why its wake failed (sleeping) or why its last sleep failed (ready). A waking machine
 * has none, because a wake clears it. A state this app doesn't know is said by its name.
 *
 * A failed wake's error is the sentence the person reads alone beside Wake it, so it already says
 * the wake failed, and the server's own sentences for a sleep say so too: the row says it once, in
 * the server's words, and then what happens next. The admin's row has no Wake, so the person wakes
 * it; a failed sleep is tried again by OpenBot once the computer is idle.
 */
export function windowsMachineSaid(machine: WindowsComputerMachine): string {
  const { error } = machine;
  switch (machine.state) {
    case "creating":
      return "Creating. This takes a few minutes.";
    case "ready":
      return error
        ? `Ready. ${error} OpenBot tries to put it to sleep again when it's next idle.`
        : "Ready";
    case "sleeping":
      return error
        ? `Asleep. ${error} They can wake it again from their Windows computer page.`
        : "Asleep";
    case "waking":
      return "Waking up";
    case "failed":
      return error ? `Couldn't create it. ${error}` : "Couldn't create it.";
    case "removing":
      return error ? `Couldn't remove it. ${error}` : "Removing…";
    default:
      return error ? `${machine.state}. ${error}` : machine.state;
  }
}
